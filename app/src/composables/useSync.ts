/** Brings this device and the server together: at the sign-in and every time the connection returns */
import { watch } from 'vue'
import { useAuth } from './useAuth'
import { isServerBook, useLocalData } from './useLocalData'
import { onReconnectPermanent } from './useNetwork'
import { useOfflineQueue } from './useOfflineQueue'
import { getChanges, sides, syncRecords } from './useRecords'
import { api } from '../api'
import { STORAGE } from '../constants/storage'
import { saveBookRate } from '../utils/listeningPreferences'
import { merge, mergeValue, same } from '../utils/merge'
import { timeOf } from '../utils/serverTime'
import { tracked } from '../utils/sessionAccount'

let synced = false
let reconnectRegistered = false

export function useSync() {
  const { isLoggedIn } = useAuth()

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
      await tracked(syncAll())
    },
    { immediate: true },
  )

  // Re-sync on reconnect (permanent — lives for app lifetime)
  if (!reconnectRegistered) {
    reconnectRegistered = true
    onReconnectPermanent(async () => {
      if (isLoggedIn.value) {
        await tracked(syncAll())
      }
    })
  }
}

async function syncAll() {
  // What was changed offline goes first: the server's older values would otherwise come back over it
  const queue = useOfflineQueue()
  await queue.replay()

  const results = await Promise.allSettled([
    queue.waiting('/user/settings') || syncSettings(),
    syncPlaces(),
    syncRecords(),
  ])

  const failed = results.filter((r) => r.status === 'rejected').length
  if (failed > 0) {
    console.warn(`[sync] ${failed}/${results.length} sync tasks failed`)
  }
}

interface Settings {
  yearly_goal: number
  playback_speed: number
}
const settingsOf = ({ yearly_goal, playback_speed }: Settings): Settings => ({ yearly_goal, playback_speed })

async function syncSettings() {
  const local = useLocalData()
  const there = settingsOf(await api.getUserSettings())
  const { known, of } = (await getChanges())('settings')
  const here = await local.getSettings()
  const row = (await local.getSyncRow<Settings>('settings', '')) ?? {}
  const change = of['']
  // Where no one has chosen anything, the server answers with the usual settings
  const { base, theirs } = sides(row, known && !change ? undefined : { value: there }, change, known)
  const settings =
    merge({ base, mine: here && settingsOf(here), theirs }, (mine, theirs) => {
      const one = (key: keyof Settings) =>
        mergeValue({ base: base?.[key], mine: mine[key], theirs: theirs[key] }, false)!
      return { yearly_goal: one('yearly_goal'), playback_speed: one('playback_speed') }
    }) ?? there
  const changed = !same(settings, there)
  if (changed) await api.updateUserSettings(settings)
  await local.setSettings(settings)
  const seen = changed ? undefined : timeOf(change?.updated) || undefined
  await local.setSyncRow('settings', '', { base: settings, seen })
  if (!localStorage.getItem(STORAGE.PLAYBACK_RATE)) saveBookRate(undefined, settings.playback_speed)
}

/** Places in books this server does not have, or has as they were before. The newer ones there are taken by the player. */
async function syncPlaces() {
  const { known, of } = (await getChanges())('places')
  if (!known) return
  for (const [bookId, place] of Object.entries(await useLocalData().getPositions())) {
    if (!isServerBook(bookId) || timeOf(place.updated) <= timeOf(of[bookId]?.updated)) continue
    await api
      .setPlaybackPosition(bookId, place.track_index, place.position, place.filename, place.updated!)
      .catch(() => {}) // the next sync tries again
  }
}
