/**
 * Sync engine: pulls server data into IndexedDB on login,
 * pushes local-only data to server.
 *
 * Strategy: server wins on first sync for shared data,
 * local-only entries get pushed to server.
 */
import { watch } from 'vue'
import { useAuth } from './useAuth'
import { isCatalogBook, reconcileBookmarks } from './useBookmarks'
import { useLocalData } from './useLocalData'
import { onReconnectPermanent } from './useNetwork'
import { api } from '../api'
import type { Collection, Quote } from '../types'

let synced = false
let reconnectRegistered = false

export function useSync() {
  const { isLoggedIn } = useAuth()
  const local = useLocalData()

  // Sync on login, reset on logout
  watch(
    isLoggedIn,
    async (loggedIn) => {
      if (!loggedIn) {
        synced = false
        return
      }
      if (synced) return
      synced = true
      await syncAll(local)
    },
    { immediate: true },
  )

  // Re-sync on reconnect (permanent — lives for app lifetime)
  if (!reconnectRegistered) {
    reconnectRegistered = true
    onReconnectPermanent(async () => {
      if (isLoggedIn.value) {
        await syncAll(local)
      }
    })
  }
}

async function syncAll(local: ReturnType<typeof useLocalData>) {
  const results = await Promise.allSettled([
    syncStatuses(local),
    syncProgress(local),
    syncSettings(local),
    syncQuotes(local),
    syncBookmarks(local),
    syncCollections(local),
    syncNotes(local),
    syncTags(local),
  ])

  const failed = results.filter((r) => r.status === 'rejected').length
  if (failed > 0) {
    console.warn(`[sync] ${failed}/${results.length} sync tasks failed`)
  }
}

async function syncStatuses(local: ReturnType<typeof useLocalData>) {
  // Push local changes to server first
  const localStatuses = await local.getAllBookStatuses()
  const serverData = await api.getAllBookStatuses()

  for (const [bookId, localEntry] of Object.entries(localStatuses)) {
    if (!isCatalogBook(bookId)) continue
    const serverEntry = serverData[bookId]
    // Push if: server has no status, OR local is newer
    if (
      !serverEntry ||
      !serverEntry.status ||
      (localEntry.updated && serverEntry.updated && localEntry.updated > serverEntry.updated)
    ) {
      try {
        await api.setBookStatus(bookId, localEntry.status)
      } catch {
        /* network error — will retry next sync */
      }
    }
  }

  // Then pull fresh server data
  const freshData = await api.getAllBookStatuses()
  const mapped: Record<string, { status: string; updated: string }> = {}
  for (const [k, v] of Object.entries(freshData)) {
    if (v && v.status) mapped[k] = { status: v.status, updated: v.updated ?? new Date().toISOString() }
  }
  await local.importStatuses(mapped)
}

async function syncProgress(local: ReturnType<typeof useLocalData>) {
  // Push local progress to server first
  const localProgress = await local.getAllProgress()
  const serverData = await api.getAllProgress()

  for (const [bookId, localPct] of Object.entries(localProgress)) {
    if (!isCatalogBook(bookId)) continue
    const serverEntry = serverData[bookId]
    // Push if local progress is higher (progress only goes up)
    if (!serverEntry || localPct > serverEntry.pct) {
      try {
        await api.setProgress(bookId, localPct)
      } catch {
        /* will retry next sync */
      }
    }
  }

  // Then pull fresh server data
  const freshData = await api.getAllProgress()
  const mapped: Record<string, number> = {}
  for (const [k, v] of Object.entries(freshData)) {
    if (v && typeof v.pct === 'number' && isFinite(v.pct)) mapped[k] = v.pct
  }
  await local.importProgress(mapped)
}

async function syncSettings(local: ReturnType<typeof useLocalData>) {
  const s = await api.getUserSettings()
  await local.setSettings(s)
}

async function syncQuotes(local: ReturnType<typeof useLocalData>) {
  try {
    const serverQuotes = await api.getQuotes()
    const existing = await local.getQuotes()
    const existingKeys = new Set(existing.map((q: Quote) => `${q.text}::${q.book}`))
    for (const q of serverQuotes) {
      const key = `${q.text}::${q.book}`
      if (!existingKeys.has(key)) {
        await local.addQuote({ text: q.text, book: q.book, author: q.author, ts: q.ts })
        existingKeys.add(key)
      }
    }
  } catch {
    // optional
  }
}

async function syncMap<T>(fetch: () => Promise<T>, store: (data: T) => Promise<void>) {
  try {
    await store(await fetch())
  } catch {
    // optional — sync failures are non-blocking
  }
}

async function syncBookmarks(local: ReturnType<typeof useLocalData>) {
  try {
    await reconcileBookmarks(local)
  } catch {
    // optional — sync failures are non-blocking
  }
}

async function syncCollections(local: ReturnType<typeof useLocalData>) {
  try {
    const serverCols = await api.getCollections()
    const existing = await local.getCollections()
    const ids = new Set(existing.map((c: Collection) => c.id))
    for (const col of serverCols) {
      if (!ids.has(col.id)) {
        await local.saveCollection(col)
        ids.add(col.id)
      }
    }
  } catch {
    // optional
  }
}

async function syncNotes(local: ReturnType<typeof useLocalData>) {
  await syncMap(
    () => api.getAllNotesMap(),
    (d) => local.importNotes(d),
  )
}

async function syncTags(local: ReturnType<typeof useLocalData>) {
  await syncMap(
    () => api.getAllTagsMap(),
    (d) => local.importTags(d),
  )
}
