/** Brings this device and the server together: at the sign-in and every time the connection returns */
import { watch } from 'vue'
import { useAuth } from './useAuth'
import { isFolderBook, isPersonal, useLocalData } from './useLocalData'
import { onReconnectPermanent } from './useNetwork'
import { meetServer } from './useServerNumbers'
import { useOfflineQueue } from './useOfflineQueue'
import { meetPlace, takeNativePlaces } from './usePlayer'
import { sides, syncRecords, takeFormerRequests } from './useRecords'
import { api } from '../api'
import type { ServerRecord } from '../types'
import { STORAGE } from '../constants/storage'
import { isAbsentBook } from '../utils/bookNumbers'
import { saveBookRate } from '../utils/listeningPreferences'
import { merge, mergeValue, same } from '../utils/merge'
import { isUnsent } from '../utils/places'
import { tracked, withinSession } from '../utils/sessionAccount'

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
  // A book this server did not have may be there by now, or be known only to the person who has just signed in
  if (await useLocalData().hasAbsentBooks()) await withinSession(meetServer).catch(() => {}) // the next sync asks again
  // What was changed offline goes first: the server's older values would otherwise come back over it
  const queue = useOfflineQueue()
  await takeFormerRequests()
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
const USUAL_SETTINGS: Settings = { yearly_goal: 24, playback_speed: 1 }
const settingsOf = ({ yearly_goal, playback_speed }: Settings): Settings => ({ yearly_goal, playback_speed })

async function syncSettings() {
  const local = useLocalData()
  // Where no one has chosen anything, there is no record
  const there = (await api.getRecords(['settings'])).records.settings?.[''] as ServerRecord<Settings> | undefined
  const here = await local.getSettings()
  const row = (await local.getSyncRow<Settings>('settings', '')) ?? {}
  const { base, theirs } = sides(row, there)
  const settings =
    merge({ base, mine: here && settingsOf(here), theirs }, (mine, theirs) => {
      const one = (key: keyof Settings) =>
        mergeValue({ base: base?.[key], mine: mine[key], theirs: theirs[key] }, false)!
      return { yearly_goal: one('yearly_goal'), playback_speed: one('playback_speed') }
    }) ?? USUAL_SETTINGS
  // Only what differs: another device may be writing the other one right now
  const known = there?.value ?? USUAL_SETTINGS
  const news = Object.fromEntries(Object.entries(settings).filter(([key, v]) => v !== known[key as keyof Settings]))
  const changed = !same(news, {})
  if (changed) await api.updateUserSettings(news)
  await local.setSettings(settings)
  await local.setSyncRow('settings', '', { base: settings, seen: changed ? undefined : there?.rev })
  if (!localStorage.getItem(STORAGE.PLAYBACK_RATE)) saveBookRate(undefined, settings.playback_speed)
}

/**
 * What was listened to here goes to the server. The places of other devices are taken by the player when a book is
 * opened; those of folders at once, as they are listened to without a connection.
 */
async function syncPlaces() {
  await takeNativePlaces()
  const { places, gone = [] } = await api.getRecords(['places'])
  const here = await useLocalData().getPositions()
  for (const bookId of new Set([...Object.keys(here), ...Object.keys(places)])) {
    if (!isPersonal(bookId) || isAbsentBook(bookId)) continue
    const place = here[bookId]
    const isLost = !!place && !(bookId in places) && !gone.includes(bookId)
    const isNew = isFolderBook(bookId) && bookId in places && places[bookId] !== place?.seen
    if (!isLost && !isNew && !(place && isUnsent(place))) continue
    await meetPlace(bookId, { again: isLost }).catch(() => {}) // the next sync tries again
  }
}
