/** Brings this device and the server together: at the sign-in and every time the connection returns */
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
    syncProgress(local),
    queue.waiting('/user/settings') || syncSettings(local),
    syncBookmarks(local),
    syncRecords(),
  ])

  const failed = results.filter((r) => r.status === 'rejected').length
  if (failed > 0) {
    console.warn(`[sync] ${failed}/${results.length} sync tasks failed`)
  }
}

async function syncProgress(local: ReturnType<typeof useLocalData>) {
  // The further one counts
  const here = await local.getAllProgress()
  const server = await api.getAllProgress()
  const further: Record<string, number> = {}
  for (const [bookId, entry] of Object.entries(server)) {
    if (entry && isFinite(entry.pct) && entry.pct > (here[bookId] ?? -1)) further[bookId] = entry.pct
  }
  await local.importProgress(further)
  for (const [bookId, pct] of Object.entries(here)) {
    // What the server does not take goes with the next sync
    if (isCatalogBook(bookId) && pct > (server[bookId]?.pct ?? -1)) await api.setProgress(bookId, pct).catch(() => {})
  }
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
