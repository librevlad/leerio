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
import { useOfflineQueue } from './useOfflineQueue'
import { syncRecords } from './useRecords'
import { api } from '../api'
import { STORAGE } from '../constants/storage'
import { saveBookRate } from '../utils/listeningPreferences'
import { timeOf } from '../utils/serverTime'
import { tracked } from '../utils/sessionAccount'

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
      await tracked(syncAll(local))
    },
    { immediate: true },
  )

  // Re-sync on reconnect (permanent — lives for app lifetime)
  if (!reconnectRegistered) {
    reconnectRegistered = true
    onReconnectPermanent(async () => {
      if (isLoggedIn.value) {
        await tracked(syncAll(local))
      }
    })
  }
}

async function syncAll(local: ReturnType<typeof useLocalData>) {
  // What was changed offline goes first: the server's older values would otherwise come back over it
  const queue = useOfflineQueue()
  await queue.replay()

  const results = await Promise.allSettled([
    queue.waiting('/user/book-status/') || syncStatuses(local),
    queue.waiting('/progress') || syncProgress(local),
    queue.waiting('/user/settings') || syncSettings(local),
    syncBookmarks(local),
    syncRecords(),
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
  /** Not taken by the server: what it answers about them is older than what is here */
  const unsent = new Set<string>()

  for (const [bookId, localEntry] of Object.entries(localStatuses)) {
    if (!isCatalogBook(bookId)) continue
    const serverEntry = serverData[bookId]
    // Push if: server has no status, OR local is newer
    if (!serverEntry || !serverEntry.status || timeOf(localEntry.updated) > timeOf(serverEntry.updated)) {
      try {
        await api.setBookStatus(bookId, localEntry.status)
      } catch {
        unsent.add(bookId)
      }
    }
  }

  // Then pull fresh server data
  const freshData = await api.getAllBookStatuses()
  const mapped: Record<string, { status: string; updated: string }> = {}
  for (const [k, v] of Object.entries(freshData)) {
    if (v && v.status && !unsent.has(k))
      mapped[k] = { status: v.status, updated: v.updated ?? new Date().toISOString() }
  }
  await local.importStatuses(mapped)
}

async function syncProgress(local: ReturnType<typeof useLocalData>) {
  // Push local progress to server first
  const localProgress = await local.getAllProgress()
  const serverData = await api.getAllProgress()
  const unsent = new Set<string>()

  for (const [bookId, localPct] of Object.entries(localProgress)) {
    if (!isCatalogBook(bookId)) continue
    const serverEntry = serverData[bookId]
    // Push if local progress is higher (progress only goes up)
    if (!serverEntry || localPct > serverEntry.pct) {
      try {
        await api.setProgress(bookId, localPct)
      } catch {
        unsent.add(bookId)
      }
    }
  }

  // Then pull fresh server data
  const freshData = await api.getAllProgress()
  const mapped: Record<string, number> = {}
  for (const [k, v] of Object.entries(freshData)) {
    if (v && typeof v.pct === 'number' && isFinite(v.pct) && !unsent.has(k)) mapped[k] = v.pct
  }
  await local.importProgress(mapped)
}

async function syncSettings(local: ReturnType<typeof useLocalData>) {
  const s = await api.getUserSettings()
  await local.setSettings(s)
  if (!localStorage.getItem(STORAGE.PLAYBACK_RATE)) saveBookRate(undefined, s.playback_speed)
}

async function syncBookmarks(local: ReturnType<typeof useLocalData>) {
  try {
    await reconcileBookmarks(local)
  } catch {
    // optional — sync failures are non-blocking
  }
}
