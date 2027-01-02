import { ref, computed, watch } from 'vue'
import { api, audioUrl } from '../api'
import { useDownloads } from './useDownloads'
import { useAuth } from './useAuth'
import { validatedEdition } from '../utils/audioEdition'
import { timeOf } from '../utils/serverTime'
import {
  adopted,
  apartFrom,
  chapterHere,
  formerSpot,
  goOn,
  heardBetween,
  isFileHere,
  isNear,
  isUnsent,
  LISTENED,
  orderOf,
  ownNames,
  spotOf,
  taken,
} from '../utils/places'
import { ownDataInPlace, sessionAccount } from '../utils/sessionAccount'
import { isUploadedBook } from '../utils/bookNumbers'
import { exclusive } from '../utils/exclusive'
import { ApiError } from '../utils/apiError'
import { useLocalBooks } from './useLocalBooks'
import { onAccountLeaving, onAccountLeft } from './useAccountData'
import { hasServerRecords, isFolderBook, isPersonal, useLocalData } from './useLocalData'
import { recordsChanged, syncRecords } from './useRecords'
import { useBookStatus } from './useBookStatus'
import { useNetwork } from './useNetwork'
import { useToast } from './useToast'
import { useFileScanner } from './useFileScanner'
import { useTracking } from './useTelemetry'
import type { Book, FsBookMeta, Track, PlaybackPosition, Spot } from '../types'
import { STORAGE } from '../constants/storage'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { PlaybackIntent, type AudioInterruption } from '../utils/playbackIntent'
import { bookRate, forgetBookRate, isOwnRate, saveBookRate, rewindAfterPause } from '../utils/listeningPreferences'
import { bookCover, serverBookCover, shrinkCover } from '../utils/bookCover'
import { formatTime, trackDisplayName } from '../utils/format'
import {
  nativeAvailable,
  nativeCatalog,
  nativeEnabled,
  nativePlayback,
  validNativeState,
  type NativePlace,
  type NativePlaybackState,
} from '../utils/nativePlayback'
import { MediaSession as NativeMediaSession } from '@jofr/capacitor-media-session'

// Cached i18n instance (dynamic import avoids a circular dependency in tests).
// Start loading at module init: loading on first use returned the raw key ("player.loadError")
// for the very first toast after app start.
type Translate = (key: string, params?: Record<string, unknown>) => string
let _i18n: { global: { t: Translate } } | null = null
void import('../i18n')
  .then((m) => {
    _i18n = m.default
  })
  .catch(() => {})
const t: Translate = (key, params = {}) => (_i18n ? _i18n.global.t(key, params) : key)

// ── Singleton state (shared across all components) ──────────────────────────

export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const

/** Seconds: a place this close to the end of a chapter is its end */
const CHAPTER_END = 0.5

/** Seconds: a longer way along the seek bar may be an accident */
const FAR_JUMP = 60

const currentBook = ref<Book | null>(null)
const tracks = ref<Track[]>([])
const currentTrackIndex = ref(0)
const isPlaying = ref(false)
const isLoading = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const _storedVol = parseFloat(localStorage.getItem(STORAGE.VOLUME) || '1')
const volume = ref(isNaN(_storedVol) || _storedVol < 0 ? 1 : Math.min(_storedVol, 1))
const isPlayerVisible = ref(false)
const playingOffline = ref(false)
const _storedRate = parseFloat(localStorage.getItem(STORAGE.PLAYBACK_RATE) || '1')
const playbackRate = ref(isNaN(_storedRate) || _storedRate <= 0 ? 1 : _storedRate)
/** The speed was chosen for this book, not for all of them */
const hasOwnRate = ref(false)
const sleepTimer = ref<number | null>(null)
const isFullscreen = ref(false)
const audioError = ref(false)
/** The name of the chapter the book stopped in when it is not here: the listener chooses, the place waits */
const chapterMissing = ref('')
/** The name of the chapter whose file is gone from its folder */
const chapterGone = ref('')
/** Screens that say what went wrong beside the buttons: no message is needed over them */
const errorPlaces = ref(0)
/** The last chapter has been played to its end */
const bookFinished = ref(false)

let sleepTimerId: ReturnType<typeof setTimeout> | null = null
let sleepAtTrackEnd = false

const downloads = useDownloads()
const localData = useLocalData()
const toast = useToast()
const { track: trackEvent, trackFirstAudio } = useTracking()

let audio: HTMLAudioElement | null = null
/** The sound of what the player shows is on its way: until it comes, the element is of the chapter before */
let isSwitching = false
/** The book is opening: the chapter and the place it opens at are not settled yet */
let isOpening = false
let activeEdition: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
const sentProgress = new Map<string, number>()
/** The last place on its way to the server */
let placeSent: Promise<unknown> = Promise.resolve()
const pendingServerSaves = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>()
let isSeeking = false
let activeSessionBook: string | null = null
let deviceChangeRegistered = false
let coverBlobUrl: string | null = null
let artwork: { src: string; type: string } | null = null
let nextTrackUrl: string | null = null
let nextTrackIndex: number | null = null
let loadOpId = 0
let playOpId = 0
let preloadInProgress = false

const focus = registerPlugin<{
  request(options: { token: number }): Promise<{ granted: boolean }>
  release(): Promise<void>
  addListener(
    event: 'interruption',
    cb: (data: { token: number; kind: AudioInterruption }) => void,
  ): Promise<PluginListenerHandle>
}>('LeerioAudioFocus')
const playbackIntent = new PlaybackIntent()
let focusListener: Promise<PluginListenerHandle | undefined> | undefined
let startPending: { token: number; promise: Promise<void> } | undefined
let manualPause: { bookId: string; track: number; at: number; position: number } | null = null

const nativeActive = ref(false)
let nativeRequested = false
let nativeSwitching = false
let nativeExpected = ''
let nativePlaylistCount = 0
let nativeListener: Promise<PluginListenerHandle | undefined> | undefined
let nativeTimeout: ReturnType<typeof setTimeout> | undefined
let lastNativeSave = 0
let nativeQueue = Promise.resolve()

function nativeCommand(action: string, value?: number, track?: number): Promise<void> {
  const run = nativeQueue.then(() => nativePlayback.command({ action, value, track }))
  nativeQueue = run.catch(() => {})
  return run
}

function issueNative(action: string, value?: number, track?: number) {
  void nativeCommand(action, value, track).catch(() => {
    if (nativeActive.value) {
      audioError.value = true
      isLoading.value = false
      toast.error(t('player.playbackError'))
    }
  })
}

function stopNativeExpectation() {
  if (nativeTimeout) clearTimeout(nativeTimeout)
  nativeTimeout = undefined
  nativeExpected = ''
}

function adoptNativeState(state: NativePlaybackState) {
  if (!nativeEnabled() || nativeSwitching || !state.bookId) return
  if (nativeExpected && nativeExpected !== state.bookId) return
  const book = useFileScanner().getFsBook(state.bookId)
  if (!book || !validNativeState(state, book)) return
  // The car or the headset chose what to play
  if (chapterMissing.value && !state.requestedPlay) return
  chapterMissing.value = ''
  const changedBook = currentBook.value?.id !== book.id
  const changedTrack = currentTrackIndex.value !== state.trackIndex
  const changedPlay = isPlaying.value !== state.playing
  if (!state.loading || state.error) stopNativeExpectation()
  if (changedBook || !nativeActive.value) {
    if (!nativeActive.value) {
      savePosition()
      stopPlaybackIntent()
      playOpId++
      dropSource()
    }
    nativeActive.value = true
    activeEdition = null
    currentBook.value = {
      id: book.id,
      title: book.title,
      author: book.author,
      folder: book.folderPath,
      category: '',
      reader: '',
      path: '',
      progress: 0,
      tags: [],
      note: '',
      mp3_count: book.tracks.length,
    }
    tracks.value = book.tracks.map((track) => ({ ...track }))
    isPlayerVisible.value = true
    playingOffline.value = true
    rememberLastPlayed(book)
    hasOwnRate.value = isOwnRate(book.id)
  }
  nativePlaylistCount = state.trackCount
  nativeRequested = state.requestedPlay
  currentTrackIndex.value = state.trackIndex
  if (!isSeeking) currentTime.value = state.seconds
  duration.value = state.duration
  isPlaying.value = state.playing
  isLoading.value = state.loading
  if (state.error && !audioError.value) void findGone()
  audioError.value = state.error
  sleepTimer.value = state.sleep
  if (Number.isFinite(state.speed) && state.speed >= 0.25 && state.speed <= 4) {
    playbackRate.value = state.speed
  }
  const stopped = !state.loading && !state.error && !state.playing && !state.requestedPlay
  const atEnd = state.trackIndex === book.tracks.length - 1 && state.duration > 0
  if (stopped && atEnd && state.seconds >= state.duration - CHAPTER_END) {
    if (ownDataInPlace()) settleChapter(book.id, true)
    finishBook()
  } else if (!state.loading) bookFinished.value = false
  if (!state.loading && !state.error) {
    pendingPosition = null
    const track = currentTrack.value
    if (track && state.duration > 0 && track.duration !== state.duration) {
      track.duration = state.duration
      useFileScanner().recordDuration(book.id, state.trackIndex, track.path, state.duration)
    }
    if (changedBook || changedTrack || changedPlay || Date.now() - lastNativeSave >= 1000) {
      lastNativeSave = Date.now()
      // Started in the car, a book whose chapter is not here leaves its place beside
      if (!isSeeking && ownDataInPlace() && settleChapter(book.id, true)) savePosition(changedBook)
    }
  }
}

function watchNative() {
  if (!nativeListener && nativeAvailable()) {
    nativeListener = nativePlayback.addListener('state', adoptNativeState).catch(() => undefined)
  }
  return nativeListener
}

const deviceCatalog = () => nativeCatalog(Object.values(useFileScanner().fsBooks.value), chapterTitle)

async function syncNativeLibrary(): Promise<void> {
  if (!nativeEnabled()) return
  await nativePlayback.publish({ books: deviceCatalog() })
}

async function restoreNative(): Promise<boolean> {
  if (!nativeEnabled()) return false
  try {
    await watchNative()
    await nativePlayback.configure({ enabled: true, external: true })
    await syncNativeLibrary()
    adoptNativeState(await nativePlayback.state())
    return nativeActive.value
  } catch {
    return false
  }
}

async function configureNative(enabled: boolean): Promise<void> {
  if (!nativeAvailable()) throw new Error('Native playback unavailable')
  if (currentBook.value) closePlayer()
  await nativeQueue
  if (enabled) {
    await watchNative()
    await nativePlayback.publish({ books: deviceCatalog() })
  }
  await nativePlayback.configure({ enabled, external: enabled })
  localStorage.setItem(STORAGE.NATIVE_PLAYBACK, String(enabled))
  if (enabled) adoptNativeState(await nativePlayback.state())
}

function focusEnabled(): boolean {
  return (
    Capacitor.isNativePlatform() &&
    Capacitor.isPluginAvailable?.('LeerioAudioFocus') === true &&
    localStorage.getItem(STORAGE.AUDIO_FOCUS) === 'true'
  )
}

function watchInterruptions() {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable?.('LeerioAudioFocus') || focusListener) return
  focusListener = focus
    .addListener('interruption', ({ token, kind }) => {
      if (nativeActive.value) return
      if (kind === 'noisy') {
        pause()
        return
      }
      const action = playbackIntent.event(token, kind)
      if (action === 'pause' || action === 'stop') {
        audio?.pause()
        savePosition()
      }
      if (action === 'stop') void focus.release().catch(() => {})
      if (action === 'resume' && audio?.src && audio.paused) {
        void audio.play().catch(() => {
          stopPlaybackIntent()
        })
      }
    })
    .catch(() => undefined)
}

const isPlayWanted = () => playbackIntent.allows(playbackIntent.token)

function stopPlaybackIntent() {
  playbackIntent.stop()
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable?.('LeerioAudioFocus')) {
    void focus.release().catch(() => {})
  }
}

/** Web autoplay remains synchronous; Android focus is opt-in. */
function playWithFocus(a: HTMLAudioElement, token: number): Promise<void> {
  if (!playbackIntent.allows(token)) return Promise.resolve()
  if (!focusEnabled()) return a.play()
  if (startPending?.token === token) return startPending.promise
  watchInterruptions()
  const promise = (async () => {
    const handle = await focusListener
    if (!playbackIntent.allows(token)) return
    if (!handle) throw new Error('Audio focus listener unavailable')
    const result = await focus.request({ token })
    if (!playbackIntent.allows(token)) return
    if (!result.granted) throw new Error('Audio focus unavailable')
    if (playbackIntent.canPlay(token)) await a.play()
  })().finally(() => {
    if (startPending?.token === token) startPending = undefined
  })
  startPending = { token, promise }
  return promise
}

// ── Computed ────────────────────────────────────────────────────────────────

const currentTrack = computed(() => tracks.value[currentTrackIndex.value] ?? null)

const totalDuration = computed(() => tracks.value.reduce((sum, t) => sum + t.duration, 0))

const totalElapsed = computed(() => {
  let elapsed = 0
  for (let i = 0; i < currentTrackIndex.value; i++) {
    elapsed += tracks.value[i]?.duration ?? 0
  }
  return elapsed + currentTime.value
})

/** Device books learn a chapter's length when it is first played */
const lengthKnown = computed(() => tracks.value.length > 0 && tracks.value.every((track) => track.duration > 0))

const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0)

const overallProgress = computed(() => (lengthKnown.value ? percent(totalElapsed.value, totalDuration.value) : 0))

/** Time and percent for the screen: of the book, or of the chapter while the book's length is unknown */
const shownTime = computed(() => {
  const [elapsed, total] = lengthKnown.value
    ? [totalElapsed.value, totalDuration.value]
    : [currentTime.value, duration.value]
  return { elapsed, total, percent: percent(elapsed, total) }
})

const playerState = computed<'idle' | 'loading' | 'playing' | 'paused' | 'error'>(() => {
  if (audioError.value) return 'error'
  if (isLoading.value) return 'loading'
  if (isPlaying.value) return 'playing'
  if (currentBook.value) return 'paused'
  return 'idle'
})

// ── Audio engine ────────────────────────────────────────────────────────────

/** What the element says is not about what the player shows */
const isOfAnother = () => nativeActive.value || isSwitching

/** A new source starts at the default speed of the element, not at the current one */
function applyRate() {
  if (audio) audio.defaultPlaybackRate = audio.playbackRate = playbackRate.value
}

function ensureAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio()
    watchInterruptions()
    audio.volume = volume.value
    applyRate()

    audio.addEventListener('timeupdate', () => {
      if (isOfAnother()) return
      if (pendingPosition && Math.abs(audio!.currentTime - pendingPosition.position) < 1.5) settlePosition()
      if (!isSeeking && !pendingPosition) currentTime.value = audio!.currentTime
    })

    // Playing means the switch is over, even if the seek fell short (track shorter than saved)
    audio.addEventListener('playing', () => {
      if (!isOfAnother()) settlePosition()
    })

    audio.addEventListener('loadedmetadata', () => {
      if (isOfAnother()) return
      duration.value = audio!.duration
      const book = currentBook.value
      const track = currentTrack.value
      if (book && track && Number.isFinite(duration.value) && duration.value > 0) {
        if (book.id.startsWith('fs:')) {
          track.duration = duration.value
          useFileScanner().recordDuration(book.id, currentTrackIndex.value, track.path, duration.value)
        } else if (!track.duration) {
          track.duration = duration.value
        }
      }
      isLoading.value = false
      updatePositionState()
    })

    audio.addEventListener('ended', () => {
      if (isOfAnother() || bookFinished.value) return
      const asleep = sleepAtTrackEnd
      // Don't auto-advance if a new track/book is already loading
      if (isLoading.value && !asleep) return
      if (asleep) setSleepTimer(null)
      if (hasNextTrack()) {
        void openTrack(currentTrackIndex.value + 1, 0, !asleep)
      } else {
        stopPlaybackIntent()
        finishBook()
      }
    })

    audio.addEventListener('play', () => {
      if (isOfAnother()) return
      isPlaying.value = true
      if (isNative) NativeMediaSession.setPlaybackState({ playbackState: 'playing' }).catch(() => {})
      startSaveTimer()
      updatePositionState()
      const book = currentBook.value
      const title = book?.title
      // Never send local titles just because a user signed into the cloud catalog.
      if (title && book && !/^(fs|lb):/.test(book.id) && useAuth().isLoggedIn.value && activeSessionBook !== title) {
        if (activeSessionBook) {
          api.stopSession(activeSessionBook).catch(() => {})
        }
        activeSessionBook = title
        api.startSession(title).catch(() => {})
      }
    })

    audio.addEventListener('pause', () => {
      if (nativeActive.value) return
      isPlaying.value = false
      if (isNative) NativeMediaSession.setPlaybackState({ playbackState: 'paused' }).catch(() => {})
      updatePositionState()
      stopSaveTimer()
      // Only save position on user-initiated pause, not during programmatic track/book switch
      if (!isLoading.value) {
        savePosition()
        if (activeSessionBook) {
          api.stopSession(activeSessionBook).catch(() => {})
          activeSessionBook = null
        }
      }
    })

    audio.addEventListener('waiting', () => {
      if (isOfAnother()) return
      isLoading.value = true
    })

    audio.addEventListener('canplay', () => {
      if (isOfAnother()) return
      isLoading.value = false
      audioError.value = false
    })

    audio.addEventListener('error', () => {
      if (isOfAnother()) return
      // Ignore errors of an empty source: what is wrong has been said, or nothing is open
      if (!audio?.src || !currentBook.value || audioError.value) return
      trackEvent('player_error')
      failAudio()
    })

    audio.addEventListener('seeked', () => {
      if (isOfAnother()) return
      updatePositionState()
    })

    // Pause when headphones are disconnected (register only once)
    if (!deviceChangeRegistered && navigator.mediaDevices?.addEventListener) {
      deviceChangeRegistered = true
      let previousDevices: string[] = []
      navigator.mediaDevices.enumerateDevices().then((devices) => {
        previousDevices = devices.filter((d) => d.kind === 'audiooutput').map((d) => d.deviceId)
      })
      navigator.mediaDevices.addEventListener('devicechange', () => {
        navigator.mediaDevices
          .enumerateDevices()
          .then((devices) => {
            const currentOutputs = devices.filter((d) => d.kind === 'audiooutput').map((d) => d.deviceId)
            if (previousDevices.length > currentOutputs.length && audio && !audio.paused && currentBook.value) {
              pause()
            }
            previousDevices = currentOutputs
          })
          .catch(() => {
            /* permission denied or unavailable */
          })
      })
    }
  }
  return audio
}

// ── Save position (debounced) ───────────────────────────────────────────────

/**
 * Where the player is heading while a book or track switches. Until the audio gets there,
 * currentTime still belongs to the previous book/track (or reads 0 before the seek), so a save
 * in that moment (page hidden, app closed, save timer) writes this target instead.
 */
let pendingPosition: { bookId: string; trackIndex: number; position: number } | null = null

/** The place being opened, on screen before its audio is there. A negative `time` counts from the end. */
function showTarget(index: number, time: number) {
  duration.value = tracks.value[index]?.duration ?? 0
  currentTime.value = Math.max(0, time < 0 ? duration.value + time : time)
}

/** The audio reached the new track: its own time is the truth again */
function settlePosition() {
  if (!pendingPosition) return
  pendingPosition = null
  if (audio) currentTime.value = audio.currentTime
  // Persist the new place at once: a chapter jump must survive a crash in the next 5 s
  savePosition()
}

function rememberLastPlayed({ id, title, author }: Pick<Book, 'id' | 'title' | 'author'>) {
  if (!ownDataInPlace()) return
  try {
    localStorage.setItem(STORAGE.LAST_PLAYED, JSON.stringify({ id, title, author }))
  } catch {
    /* Full storage must not interrupt playback. */
  }
}

/** When listening was last written down */
let heardTo = { bookId: '', at: 0, isPlaying: false }

/** The listener chose the place in this book: however short the listening, it is not a book opened for a moment */
let chosenIn: string | undefined

/** Chapters of the listener's books of the server, as they were last read here */
const chaptersRead = new Map<string, Track[]>()
/** The one of them whose chapters the player has */
let chaptersOf = ''

/** The name of the file itself, which stays when the listener gives the chapter another one */
const fileName = (bookId: string, tracks: Track[], index: number) =>
  isFolderBook(bookId) || isUploadedBook(bookId) ? ownNames(tracks)[index] : tracks[index]?.filename

/** `unwatched`: it went on without this window */
function savePosition(unwatched = false) {
  if (!currentBook.value || !ownDataInPlace()) return
  const pending = pendingPosition?.bookId === currentBook.value.id ? pendingPosition : null
  if (!pending && !currentTrack.value) return
  // Don't save position 0 during loading — seek hasn't happened yet
  if (!pending && (isOpening || (isLoading.value && currentTime.value === 0))) return

  // Save to IndexedDB (primary offline store)
  const bookId = currentBook.value.id
  const trackIdx = pending ? pending.trackIndex : currentTrackIndex.value
  const pos = pending ? pending.position : currentTime.value
  if (!Number.isInteger(trackIdx) || trackIdx < 0 || !Number.isFinite(pos) || pos < 0) return
  const previous = storedPosition(bookId)
  // The chapters of the book may be on their way
  const files = isUploadedBook(bookId) ? (chaptersRead.get(bookId) ?? []) : tracks.value
  const filename =
    fileName(bookId, files, trackIdx) ?? (previous?.track_index === trackIdx ? previous.filename : undefined)
  const now = Date.now()
  const wasPlaying = isPlaying.value && heardTo.isPlaying && heardTo.bookId === bookId
  const choice = chosenIn === bookId ? LISTENED : 0
  const watched = choice + (wasPlaying ? Math.min(60, (now - heardTo.at) / 1000) : 0)
  heardTo = { bookId, at: now, isPlaying: isPlaying.value }
  const unchanged = previous?.track_index === trackIdx && previous.position === pos
  const spot = { track_index: trackIdx, position: pos, filename, updated: new Date(now).toISOString() }
  const snapshot: PlaybackPosition =
    unchanged && previous?.updated
      ? { ...previous, filename, finished: undefined }
      : goOn(previous, spot, unwatched ? heardBetween(previous, spot) : watched)
  if (!unchanged) chosenIn = undefined
  if (bookFinished.value) snapshot.finished = true
  else delete snapshot.finished

  const pct = bookFinished.value ? 100 : Math.round(overallProgress.value)
  if (pct > 0 && !isOpening) {
    localData.setProgress(bookId, pct).catch(() => {})
  }

  keepPlace(bookId, snapshot)

  if (bookId.startsWith('lb:')) return
  // Mid-switch the track list may still be the previous book's: the server gets the next save
  if (pending) return

  // Throttle API saves while allowing local recovery every second
  // HttpOnly auth cookies are not readable by JavaScript. Use the authenticated session.
  const auth = useAuth()
  if (!auth.isLoggedIn.value) return

  // Keep independent, bounded-latency saves per book and account.
  const account = auth.user?.value?.user_id
  const key = JSON.stringify([account, bookId])
  // Another device knows the same files by their edition, whatever the folder is called there
  const edition = isFolderBook(bookId) ? activeEdition : null
  const send = () => {
    if (!auth.isLoggedIn.value || auth.user?.value?.user_id !== account || !ownDataInPlace()) return
    const place = storedPosition(bookId)
    if (!place || !isUnsent(place)) return
    placeSent = meetPlace(bookId, { place }).catch(() => {})
    if (edition) placeSent = placeSent.then(() => sendToEdition(edition, bookId, place)).catch(() => {})
    if (pct > 0 && hasServerRecords(bookId) && sentProgress.get(key) !== pct) {
      sentProgress.set(key, pct)
      void syncRecords(['progress'])
    }
  }
  const queued = pendingServerSaves.get(key)
  if (queued) {
    queued.send = send
    return
  }
  const timer = setTimeout(() => {
    const job = pendingServerSaves.get(key)
    pendingServerSaves.delete(key)
    job?.send()
  }, 5_000)
  pendingServerSaves.set(key, { timer, send })
}

function startSaveTimer() {
  stopSaveTimer()
  saveTimer = setInterval(() => savePosition(), 1_000)
}

/** The place at the end of the last chapter stays marked as finished until the listener leaves it */
function finishBook() {
  const book = currentBook.value
  if (!book || bookFinished.value) return
  bookFinished.value = true
  isPlaying.value = false
  currentTime.value = duration.value || currentTime.value
  if (sleepTimer.value !== null) setSleepTimer(null)
  // The phone engine still stands at the end when the app starts again: the listener may have taken the mark off
  const isKnown = storedPosition(book.id)?.finished
  savePosition()
  if (!isKnown) markFinished(book.id)
}

const markFinished = (bookId: string) =>
  void useBookStatus()
    .saveStatus(bookId, 'done')
    .catch(() => {})

/**
 * The listener has started it. A finished book stays so while a part of it is heard again; `anew`: from its
 * beginning, or with the chapters it got after its end, it is not finished any more.
 */
async function markListening(bookId: string, anew = false) {
  const status = await localData.getRecord('statuses', bookId)
  if (status !== 'reading' && (status !== 'done' || anew)) await useBookStatus().saveStatus(bookId, 'reading')
  if (anew) await localData.setProgress(bookId, 0)
}

// The next person must not receive this one's place
onAccountLeaving(() => {
  if (currentBook.value && isPersonal(currentBook.value.id)) closePlayer()
})

/** After the player has closed: it saves its last place by then */
function forgetNativePlaces(bookId?: string): Promise<void> {
  if (!nativeAvailable()) return Promise.resolve()
  return nativeQueue.then(() => nativePlayback.forget({ bookId }))
}
onAccountLeft(() => forgetNativePlaces())

/** What was listened to in the car while the app was closed */
export async function takeNativePlaces(): Promise<void> {
  if (!nativeEnabled()) return
  for (const { id, tracks } of Object.values(useFileScanner().fsBooks.value)) {
    if (currentBook.value?.id !== id) await takeNativePlace(id, tracks)
  }
}

/** Before the chapters of a book get other numbers: what the phone engine kept is by the former ones */
export async function settleNativePlace(bookId: string, tracks: Track[]): Promise<void> {
  if (!nativeEnabled()) return
  if (currentBook.value?.id !== bookId) await takeNativePlace(bookId, tracks)
  await forgetNativePlaces(bookId)
}

async function takeNativePlace(bookId: string, tracks: Track[]) {
  const { track, ms = -1, updated = 0 } = await nativePlayback.saved({ bookId }).catch(() => ({}) as NativePlace)
  const previous = storedPosition(bookId)
  if (track === undefined || !tracks[track] || !Number.isFinite(ms) || ms < 0) return
  if (updated <= timeOf(previous?.updated) || !ownDataInPlace()) return
  const position = ms / 1000
  const { duration } = tracks[track]
  const filename = fileName(bookId, tracks, track)
  const spot = { track_index: track, position, filename, updated: new Date(updated).toISOString() }
  const isMissing = previous && !here(bookId, previous)
  const place = goOn(isMissing ? apartFrom(previous) : previous, spot, heardBetween(previous, spot))
  if (track === tracks.length - 1 && position >= (duration || Infinity) - CHAPTER_END) {
    place.finished = true
    markFinished(bookId)
  }
  openFrom(bookId, place)
  placesTaken.value++
}

// Save position when user closes/refreshes tab — never lose progress
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => savePosition())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') savePosition()
  })
}

function stopSaveTimer() {
  if (saveTimer) {
    clearInterval(saveTimer)
    saveTimer = null
  }
}

// ── Media Session ───────────────────────────────────────────────────────────

function dropArtwork() {
  if (coverBlobUrl) URL.revokeObjectURL(coverBlobUrl)
  coverBlobUrl = null
  artwork = null
}

async function loadArtwork(book: Book): Promise<void> {
  dropArtwork()
  const coverOpId = loadOpId

  try {
    if (/^(lb|fs):/.test(book.id)) {
      const cover = bookCover(book)
      if (!cover) return
      // A page may not read pixels of another site's picture: a cover found online goes as its address
      const src = cover.startsWith('data:') ? await shrinkCover(cover) : cover
      if (loadOpId === coverOpId) artwork = { src, type: 'image/jpeg' }
      return
    }
    const response = await fetch(serverBookCover(book.id), { credentials: 'include', redirect: 'follow' })
    if (!response.ok || loadOpId !== coverOpId) return

    const type = response.headers.get('Content-Type') || 'image/jpeg'
    if (type.includes('svg')) return

    const blob = await response.blob()
    if (loadOpId !== coverOpId) return // book changed during fetch — discard
    coverBlobUrl = URL.createObjectURL(blob)
    artwork = { src: coverBlobUrl, type }
  } catch {
    // Cover fetch failed — skip artwork
  }
}

/** The chapter's name as the player shows it */
function chapterTitle(filename: string, index: number): string {
  return trackDisplayName(filename, index, t)
}

const isNative = Capacitor.isNativePlatform()

function updateMediaSession() {
  if (nativeActive.value) return
  if (!currentBook.value) return

  const images: MediaImage[] = artwork ? [{ ...artwork, sizes: '512x512' }] : []
  const title = currentTrack.value ? chapterTitle(currentTrack.value.filename, currentTrackIndex.value) : ''
  const artist = currentBook.value.author
  const album = currentBook.value.title

  // Web Media Session API
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist,
      album,
      ...(images.length && { artwork: images }),
    })

    navigator.mediaSession.setActionHandler('play', play)
    navigator.mediaSession.setActionHandler('pause', pause)
    navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack())
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack())
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime != null) seek(details.seekTime)
    })
    navigator.mediaSession.setActionHandler('seekbackward', (details) => {
      skipBackward(details.seekOffset)
    })
    navigator.mediaSession.setActionHandler('seekforward', (details) => {
      skipForward(details.seekOffset ?? 30)
    })
  }

  // Native foreground service (Android notification + background playback)
  if (isNative) {
    // Always send an array: the Android plugin calls artwork.toList() and crashes the app on null
    NativeMediaSession.setMetadata({ title, artist, album, artwork: images }).catch(() => {})
    NativeMediaSession.setPlaybackState({ playbackState: isPlaying.value ? 'playing' : 'paused' }).catch(() => {})
    NativeMediaSession.setActionHandler({ action: 'play' }, play).catch(() => {})
    NativeMediaSession.setActionHandler({ action: 'pause' }, pause).catch(() => {})
    NativeMediaSession.setActionHandler({ action: 'previoustrack' }, () => prevTrack()).catch(() => {})
    NativeMediaSession.setActionHandler({ action: 'nexttrack' }, () => nextTrack()).catch(() => {})
    NativeMediaSession.setActionHandler({ action: 'seekbackward' }, () => skipBackward()).catch(() => {})
    NativeMediaSession.setActionHandler({ action: 'seekforward' }, () => skipForward(30)).catch(() => {})
  }
}

function updatePositionState() {
  if (nativeActive.value) return
  if (!audio) return
  try {
    const dur = isFinite(audio.duration) ? audio.duration : 0
    const pos = isFinite(audio.currentTime) ? audio.currentTime : 0
    if (dur > 0) {
      const state = { duration: dur, position: Math.min(pos, dur), playbackRate: audio.playbackRate || 1 }
      if ('mediaSession' in navigator) navigator.mediaSession.setPositionState(state)
      if (isNative) NativeMediaSession.setPositionState(state).catch(() => {})
    }
  } catch {
    // setPositionState can throw in some browsers
  }
}

// ── Resolve audio source (local or server) ──────────────────────────────────

async function resolveAudioSrc(bookId: string, trackIndex: number): Promise<string> {
  // Filesystem book (scanned from device, ExternalStorage)
  if (bookId.startsWith('fs:')) {
    const track = tracks.value[trackIndex]
    if (!track?.path) return ''
    try {
      const uri = await Filesystem.getUri({
        path: track.path,
        directory: Directory.ExternalStorage,
      })
      playingOffline.value = true
      return Capacitor.convertFileSrc(uri.uri)
    } catch {
      return ''
    }
  }
  // Local book (device-only, stored in IndexedDB)
  if (bookId.startsWith('lb:')) {
    const { getLocalAudioUrl: getLocalUrl } = useLocalBooks()
    // Unreadable storage is a file that failed: the player shows Retry instead of loading forever
    const url = await getLocalUrl(bookId, trackIndex).catch(() => null)
    playingOffline.value = true
    return url || ''
  }
  // External URL (e.g. direct MP3 link)
  const track = tracks.value[trackIndex]
  if (track?.url) {
    playingOffline.value = false
    return track.url
  }
  // Local downloads (native app)
  if (downloads.isNative.value && downloads.isTrackDownloaded(bookId, trackIndex)) {
    const localUrl = await downloads.getLocalAudioUrl(bookId, trackIndex)
    if (localUrl) {
      playingOffline.value = true
      return localUrl
    }
  }
  playingOffline.value = false
  // The chapters of the server are out of reach without a connection
  return useNetwork().isOnline.value ? audioUrl(bookId, trackIndex, track?.path) : ''
}

function dropSource() {
  isSwitching = false
  isOpening = false
  if (!audio) return
  audio.pause()
  audio.src = ''
}

/** Without a source the player says why and offers to try again */
function openSource(a: HTMLAudioElement, src: string): boolean {
  if (src) {
    isSwitching = false
    isOpening = false
    a.src = src
    a.load()
    return true
  }
  dropSource()
  failAudio()
  return false
}

const playbackErrorText = computed(() => {
  const name = chapterMissing.value || chapterGone.value
  if (name) return t('player.chapterMissing', { name })
  return t(useNetwork().isOnline.value ? 'player.loadError' : 'player.unavailableOffline')
})

/** The file may have been deleted or renamed in its folder */
async function findGone() {
  chapterGone.value = ''
  const index = currentTrackIndex.value
  const track = currentTrack.value
  if (!currentBook.value?.id.startsWith('fs:') || !track?.path) return
  if ((await useFileScanner().isFileGone(track.path)) && currentTrack.value === track) {
    chapterGone.value = chapterTitle(track.filename, index)
  }
}

/** The open player names the error next to Retry; elsewhere a message does */
function failAudio() {
  audioError.value = true
  isLoading.value = false
  isPlaying.value = false
  stopSaveTimer()
  stopPlaybackIntent()
  void findGone().then(() => {
    if (audioError.value && !isFullscreen.value && !errorPlaces.value) toast.error(playbackErrorText.value)
  })
}

/** A source that failed to load is reported by the audio itself */
function sayNotPlayed(e: unknown) {
  if (audio?.error || (e instanceof DOMException && e.name === 'AbortError')) return
  toast.error(t('player.playbackError'))
}

// ── Actions ─────────────────────────────────────────────────────────────────

export interface ResumePlace {
  trackIndex: number
  seekPos: number
  /** The book was listened to the end */
  finished?: boolean
}

const placeOf = (pos: PlaybackPosition): ResumePlace => ({
  trackIndex: pos.track_index >= 0 ? pos.track_index : 0,
  seekPos: isFinite(pos.position) && pos.position >= 0 ? pos.position : 0,
  finished: pos.finished,
})

/** localStorage: instant and offline. A damaged row counts as none. */
function storedPosition(bookId: string): PlaybackPosition | undefined {
  try {
    return JSON.parse(localStorage.getItem(`${STORAGE.POSITION_PREFIX}${bookId}`) || 'null') ?? undefined
  } catch {
    return undefined
  }
}

/** Both storages, as each may refuse */
function keepPlace(bookId: string, place: PlaybackPosition) {
  localData.setPosition(bookId, place).catch(() => {})
  try {
    localStorage.setItem(`${STORAGE.POSITION_PREFIX}${bookId}`, JSON.stringify(place))
  } catch {
    // localStorage full
  }
}

/** A newer place of the book that is opening: until it is there, this one is saved. Not here: nothing is, and no chapter is open */
function openFrom(bookId: string, place: PlaybackPosition) {
  keepPlace(bookId, place)
  if (pendingPosition?.bookId !== bookId) return
  const spot = here(bookId, place)
  pendingPosition = spot ? { bookId, trackIndex: spot.track_index, position: spot.position } : null
  if (!spot) currentTrackIndex.value = -1
}

const keptPlace = async (bookId: string) =>
  newestPosition(storedPosition(bookId), await localData.getPosition(bookId).catch(() => undefined))

/** The place among the chapters that are here: a folder may hold others than on another device */
function here<T extends Spot>(bookId: string, spot: T | null | undefined): T | undefined {
  const files = isFolderBook(bookId) ? useFileScanner().getFsBook(bookId)?.tracks : chaptersRead.get(bookId)
  if (!spot || !files) return spot ?? undefined
  const track_index = chapterHere(spot, files)
  return track_index === undefined ? undefined : { ...spot, track_index }
}

/** Saved listening position. null if the book was never started. */
export function savedPosition(bookId: string): ResumePlace | null {
  const saved = here(bookId, storedPosition(bookId))
  return saved ? placeOf(saved) : null
}

/** Grows when a place comes from the server */
const placesTaken = ref(0)

interface MeetOptions {
  signal?: AbortSignal
  /** What to send; without it, what is kept here and was not sent yet */
  place?: PlaybackPosition
  /** The server has lost what it was sent */
  again?: boolean
  /** The player asks before it goes to the place itself */
  opening?: boolean
}

/**
 * This device and the server come to one place in the book: what was listened to here is sent, and the server says
 * which place stays.
 */
export async function meetPlace(bookId: string, options: MeetOptions = {}): Promise<void> {
  const { signal, again = false, opening = false } = options
  const account = sessionAccount()
  let sent = options.place ?? (await keptPlace(bookId))
  if (sent && !again && !isUnsent(sent)) sent = undefined
  if (sent && !sent.by) keepPlace(bookId, (sent = { ...sent, by: crypto.randomUUID() }))
  const answer = sent
    ? await api.setPlaybackPosition(bookId, sent, signal)
    : await api.getPlaybackPosition(bookId, signal)
  const mine = await keptPlace(bookId)
  if (!answer.updated || account !== sessionAccount() || !ownDataInPlace()) return
  // The book was deleted meanwhile
  if (sent && !mine) return
  if (sent && answer.by === sent.by) {
    if (mine!.by !== sent.by) return
    keepPlace(bookId, taken(mine!, sent, answer))
    placesTaken.value++
    const former = here(bookId, answer.former)
    const isNew = former && !(mine!.former && isNear(mine!.former, answer.former!))
    if (isNew && currentBook.value?.id === bookId) {
      offerPlace(former.track_index, former.position, () => void returnToFormer(currentBook.value!))
    }
    return
  }
  if (answer.updated === mine?.seen) return
  // An old copy of its database
  if (!sent && timeOf(answer.updated) < timeOf(mine?.seen)) return meetPlace(bookId, { ...options, again: true })
  const place = adopted(answer, mine)
  if (opening) {
    openFrom(bookId, place)
  } else {
    if (currentBook.value?.id === bookId) return goThere(bookId, place)
    keepPlace(bookId, place)
  }
  placesTaken.value++
}

let offered = ''

/** The book in the player was listened to on another device. The sound is never moved by itself, only what waits. */
function goThere(bookId: string, place: PlaybackPosition) {
  if (isLoading.value) {
    const stop = watch(isLoading, () => {
      stop()
      if (useAuth().isLoggedIn.value) void meetPlace(bookId).catch(() => {})
    })
    return
  }
  const spot = here(bookId, place)
  if (chapterMissing.value) {
    keepPlace(bookId, place)
    if (spot) void loadBook(currentBook.value!, undefined, false, 0, isFullscreen.value)
    return
  }
  // Until it is sent as the place that stays, the one of the server is known as not seen
  if (!spot) return
  if (isPlaying.value || nativeRequested) {
    if (offered === place.seen) return
    offered = place.seen!
    return offerPlace(spot.track_index, spot.position)
  }
  moveTo(spot.track_index, spot.position)
  keepPlace(bookId, place)
  placesTaken.value++
}

/** Listened to further on another device: the place kept here follows, so that the labels tell the truth */
export const takeRemotePosition = (bookId: string): Promise<void> => meetPlace(bookId)

async function sendToEdition(edition: string, bookId: string, place: PlaybackPosition) {
  const answer = await api.setPlaybackPosition(edition, { ...place, filename: '', seen: place.editionSeen })
  const mine = storedPosition(bookId)
  if (mine && mine.by === place.by && answer.by === place.by)
    keepPlace(bookId, { ...mine, editionSeen: answer.updated })
}

/** The same files listened to on a device where the folder is called otherwise */
async function meetEdition(edition: string, bookId: string, signal: AbortSignal) {
  const answer = await api.getPlaybackPosition(edition, signal)
  const mine = await keptPlace(bookId)
  if (!answer.updated || (mine && (answer.updated === mine.editionSeen || answer.by === mine.by))) return
  const place = adopted(answer, mine)
  // By their edition the files are the same, whatever they are called here
  const isSame = mine && !here(bookId, mine) && isNear(place, { ...mine, filename: '' })
  if (mine && !isSame && timeOf(mine.updated) >= timeOf(place.updated)) return
  // For the folder it is a place of this device
  const { seen, sent } = mine ?? {}
  openFrom(bookId, { ...place, seen, sent, editionSeen: answer.updated, former: mine && spotOf(mine) })
}

/** Where listening was before another place took over: the way back to it */
export function formerPosition(bookId: string): ResumePlace | null {
  void placesTaken.value
  const place = storedPosition(bookId)
  const former = here(bookId, place?.former)
  if (!place || !former) return null
  // By the chapters of here: the same place under the name of another file leads nowhere
  const { track_index } = here(bookId, place) ?? place
  const spot = formerSpot({ ...place, track_index, filename: '', former: { ...former, filename: '' } })
  return spot ? placeOf(spot) : null
}

/** The place that is left becomes the former one */
async function returnToFormer(book: Book) {
  const former = formerPosition(book.id)
  if (!former) return
  const isHere = currentBook.value?.id === book.id
  const updated = new Date().toISOString()
  const spot = { ...spotOf(storedPosition(book.id)!.former!), track_index: former.trackIndex, updated }
  if (isHere) savePosition()
  const left = spotOf(storedPosition(book.id)!)
  if (isHere) moveTo(former.trackIndex, former.seekPos)
  keepPlace(book.id, { ...goOn(storedPosition(book.id), spot, LISTENED), former: left })
  placesTaken.value++
  if (!isHere) await loadBook(book, former.trackIndex, true, former.seekPos)
}

/**
 * Where listening resumes, for labels on screen: live for the book in the player (reactive —
 * a computed over it follows track changes), saved for every other book and read again once a
 * newer place has come from the server.
 */
export function resumePosition(bookId: string): ResumePlace | null {
  if (currentBook.value?.id === bookId && !chapterMissing.value) {
    return { trackIndex: currentTrackIndex.value, seekPos: currentTime.value, finished: bookFinished.value }
  }
  void placesTaken.value // localStorage does not say when it changes
  return savedPosition(bookId)
}

/** The book is deleted together with its place. The one that is on its way must not come after that. */
export async function forgetPlaceElsewhere(bookId: string): Promise<void> {
  await forgetNativePlaces(bookId).catch(() => {})
  if (!useAuth().isLoggedIn.value) return
  await placeSent
  await api.forgetPlaybackPosition(bookId)
}

function newestPosition(a?: PlaybackPosition, b?: PlaybackPosition): PlaybackPosition | undefined {
  const valid = (p?: PlaybackPosition) =>
    p && Number.isInteger(p.track_index) && p.track_index >= 0 && Number.isFinite(p.position) && p.position >= 0
  if (!valid(a)) return valid(b) ? b : undefined
  if (!valid(b)) return a
  return timeOf(b!.updated) > timeOf(a!.updated) ? b : a
}

function restorePosition(bookId: string, startTrackIndex?: number, startSeconds = 0): ResumePlace {
  if (startTrackIndex !== undefined) {
    return {
      trackIndex: startTrackIndex,
      seekPos: Number.isFinite(startSeconds) && startSeconds >= 0 ? startSeconds : 0,
    }
  }
  return savedPosition(bookId) ?? { trackIndex: 0, seekPos: 0 }
}

/**
 * Put the player at the place a book opens from; the audio follows.
 * A finished book starts over when it is played, and stays finished when it is only opened.
 */
function openAt(bookId: string, place: ResumePlace): ResumePlace {
  // Play or Pause may have been pressed while the book was opening
  const isPlayed = isPlayWanted()
  let start = place.trackIndex < tracks.value.length ? place : { trackIndex: 0, seekPos: 0 }
  const atEnd = start.finished && start.trackIndex === tracks.value.length - 1
  if (atEnd && isPlayed) start = { trackIndex: 0, seekPos: 0 }
  else if (atEnd) bookFinished.value = true
  const isBeginning = !start.trackIndex && !start.seekPos
  if (isPlayed && (place.finished || isBeginning)) markListening(bookId, true).catch(() => {})
  currentTrackIndex.value = start.trackIndex
  pendingPosition = { bookId, trackIndex: start.trackIndex, position: start.seekPos }
  showTarget(start.trackIndex, start.seekPos)
  return start
}

/**
 * Seek to the saved position once metadata loads, then play if requested.
 * The seek must happen even without autoplay (resume after app restart): otherwise the
 * player sits at 0:00 and the next savePosition() overwrites the real position with 0.
 * A place at the end of a chapter leads to the next one: played from there, audio replays the chapter.
 */
function startAt(a: HTMLAudioElement, seekPos: number, opId: number) {
  const trackOp = playOpId
  // Play or Pause may have been pressed while the book was opening
  const { token } = playbackIntent
  const autoplay = playbackIntent.allows(token)
  if (seekPos > 0) {
    const onLoaded = () => {
      a.removeEventListener('loadedmetadata', onLoaded)
      if (loadOpId !== opId || playOpId !== trackOp) return // stale — don't seek or play
      if (a.duration > 0 && seekPos >= a.duration - CHAPTER_END && !bookFinished.value) {
        // Or since then
        if (hasNextTrack()) return void openTrack(currentTrackIndex.value + 1, 0, isPlayWanted())
        if (isPlayWanted()) return void openTrack(0, 0, true)
        bookFinished.value = true
      }
      a.currentTime = seekPos
      currentTime.value = seekPos
      if (autoplay) playWithFocus(a, token).catch((e) => console.warn('Auto-play blocked:', e))
    }
    a.addEventListener('loadedmetadata', onLoaded)
  } else if (autoplay) {
    playWithFocus(a, token).catch((e) => console.warn('Auto-play blocked:', e))
  }
}

/** The chapter is not here: the player says so, and nothing sounds until another one is chosen */
function sayMissing({ filename = '', track_index }: Pick<Spot, 'filename' | 'track_index'>) {
  chapterMissing.value = chapterTitle(filename, track_index)
  currentTrackIndex.value = -1
  pendingPosition = null
  nextTrackUrl = null
  nextTrackIndex = null
  dropSource()
  currentTime.value = 0
  duration.value = 0
  failAudio()
  updateMediaSession()
}

/**
 * The chapter of the kept place is not here, or is known by its number only: the place itself is kept beside.
 * False: there is nothing to play until the listener has chosen.
 */
function settleChapter(bookId: string, isChosen: boolean): boolean {
  const place = storedPosition(bookId)
  if (!place) return true
  const files = tracks.value
  if (!here(bookId, place)) {
    if (!isChosen) sayMissing(place)
    else keepPlace(bookId, apartFrom(place))
    return isChosen
  }
  if (!isFileHere(place, files)) {
    keepPlace(bookId, { ...place, filename: fileName(bookId, files, place.track_index), former: spotOf(place) })
  }
  return true
}

/** Takes what was put into the folder of a book since the last scan */
let readFolder: (bookId: string) => Promise<unknown> = async () => {}
export const onChapterMissing = (read: typeof readFolder) => void (readFolder = read)

const fsTracks = (book: FsBookMeta): Track[] =>
  book.tracks.map(({ index, filename, path, duration }) => ({ index, filename, path, duration }))

async function loadBook(book: Book, startTrackIndex?: number, autoplay = true, startSeconds = 0, isShown = true) {
  if (startTrackIndex !== undefined && (!Number.isInteger(startTrackIndex) || startTrackIndex < 0)) return
  trackEvent('player_load_book', { bookId: book.id })
  const opId = ++loadOpId
  stopPlaybackIntent()
  if (autoplay) playbackIntent.start()
  chosenIn = undefined
  playOpId++ // Cancel any in-flight playTrack
  nextTrackUrl = null
  nextTrackIndex = null

  // Stop current audio immediately — no overlap between books
  nativeSwitching = true
  stopNativeExpectation()
  if (nativeActive.value) {
    savePosition()
    try {
      await nativeCommand('clear')
    } catch {
      if (opId === loadOpId) {
        nativeSwitching = false
        toast.error(t('player.playbackError'))
      }
      return
    }
    if (opId !== loadOpId) return
    nativeActive.value = false
    keepSleepTimer()
  }
  if (nativeEnabled() && !book.id.startsWith('fs:')) {
    await nativePlayback.configure({ enabled: true, external: false }).catch(() => {})
    if (opId !== loadOpId) return
  }
  if (audio && !audio.paused) {
    savePosition()
    audio.pause()
  }
  isSwitching = true
  isOpening = true
  isPlaying.value = false

  if (activeSessionBook && activeSessionBook !== book.title) {
    api.stopSession(activeSessionBook).catch(() => {})
    activeSessionBook = null
  }
  activeEdition = null
  chaptersOf = ''
  isLoading.value = true
  audioError.value = false
  chapterMissing.value = ''
  // The buttons must not reach for the chapters of the book before
  if (currentBook.value?.id !== book.id) tracks.value = []
  currentBook.value = book
  if (startTrackIndex !== undefined) chosenIn = book.id
  bookFinished.value = false
  manualPause = null
  playbackRate.value = bookRate(book.id)
  hasOwnRate.value = isOwnRate(book.id)
  applyRate()
  // Until the audio gets there, a save writes where this book resumes — never the previous book's time
  const resume = restorePosition(book.id, startTrackIndex, startSeconds)
  pendingPosition = { bookId: book.id, trackIndex: resume.trackIndex, position: resume.seekPos }
  const kept = storedPosition(book.id)
  // The kept place is not among the chapters here: until that is settled there is nothing to save over it
  if (kept && !here(book.id, kept)) pendingPosition = null
  currentTrackIndex.value = pendingPosition?.trackIndex ?? startTrackIndex ?? -1
  currentTime.value = pendingPosition?.position ?? 0
  duration.value = 0
  isPlayerVisible.value = true
  rememberLastPlayed(book)
  if (isShown) isFullscreen.value = true

  try {
    const isFsBook = book.id.startsWith('fs:')
    const isLocalBook = book.id.startsWith('lb:')
    const isUserBook = book.id.startsWith('ub:')
    const { isOnline } = useNetwork()

    if (isFsBook) {
      // Filesystem book: load from persistent scanner storage
      const { getFsBook } = useFileScanner()
      const fsMeta = getFsBook(book.id)
      if (!fsMeta) throw new Error('Filesystem book not found')
      tracks.value = fsTracks(fsMeta)
      playingOffline.value = true

      let place = restorePosition(book.id, startTrackIndex, startSeconds)
      if (fsMeta.edition) activeEdition = await validatedEdition(fsMeta)
      if (loadOpId !== opId) return
      if (startTrackIndex === undefined) {
        if (nativeEnabled()) await takeNativePlace(book.id, tracks.value)
        if (loadOpId !== opId) return
        if (useAuth().isLoggedIn.value && isOnline.value) {
          const controller = new AbortController()
          // The sound is here: a slow connection does not hold it
          const timeout = setTimeout(() => controller.abort(), 1500)
          const { signal } = controller
          await meetPlace(book.id, { signal, opening: true }).catch(() => {})
          if (activeEdition) await meetEdition(activeEdition, book.id, signal).catch(() => {})
          clearTimeout(timeout)
        }
        const kept = await keptPlace(book.id)
        if (loadOpId !== opId) return
        if (kept) openFrom(book.id, kept)
        if (kept && !here(book.id, kept)) {
          await readFolder(book.id).catch(() => {})
          if (loadOpId !== opId) return
          const now = getFsBook(book.id)
          if (now && now !== fsMeta) {
            tracks.value = fsTracks(now)
            activeEdition = null
          }
        }
        place = restorePosition(book.id)
      }
      if (!settleChapter(book.id, startTrackIndex !== undefined)) return

      if (nativeEnabled()) {
        await watchNative()
        await nativePlayback.configure({ enabled: true, external: true })
        await syncNativeLibrary()
        if (loadOpId !== opId) return
        const start = openAt(book.id, place)
        const isPlayed = isPlayWanted()
        stopSleepClock()
        nativeActive.value = true
        isOpening = isSwitching = false
        nativeExpected = book.id
        nativeRequested = isPlayed
        nativePlaylistCount = tracks.value.length
        currentTime.value = start.seekPos
        await nativePlayback.loadBook({
          bookId: book.id,
          trackIndex: start.trackIndex,
          seconds: start.seekPos,
          speed: playbackRate.value,
          volume: volume.value,
          play: isPlayed,
        })
        if (loadOpId !== opId) return
        nativeSwitching = false
        keepSleepTimer()
        nativeTimeout = setTimeout(() => {
          if (nativeExpected === book.id) {
            stopNativeExpectation()
            audioError.value = true
            isLoading.value = false
          }
        }, 10_000)
        const state = await nativePlayback.state()
        if (loadOpId === opId) adoptNativeState(state)
        return
      }

      const start = openAt(book.id, place)
      const a = ensureAudio()
      const fsUrl = await resolveAudioSrc(book.id, start.trackIndex)
      if (loadOpId !== opId) return
      if (openSource(a, fsUrl)) startAt(a, start.seekPos, opId)

      await loadArtwork(book)
      if (loadOpId !== opId) return
      updateMediaSession()
      preloadNextTrack()
      isLoading.value = false
      return
    }

    if (isLocalBook) {
      // Local-only book: load from IndexedDB
      const { getLocalBook, getLocalAudioUrl: getLocalUrl } = useLocalBooks()
      const lb = getLocalBook(book.id)
      if (!lb) throw new Error('Local book not found')
      tracks.value = lb.tracks.map((t) => ({
        index: t.index,
        filename: t.filename,
        path: t.path,
        duration: t.duration,
      }))
      playingOffline.value = true

      const start = openAt(book.id, restorePosition(book.id, startTrackIndex, startSeconds))
      const a = ensureAudio()
      const localUrl = await getLocalUrl(book.id, start.trackIndex)
      if (loadOpId !== opId) return
      if (openSource(a, localUrl || '')) startAt(a, start.seekPos, opId)

      await loadArtwork(book)
      if (loadOpId !== opId) return
      updateMediaSession()
      return
    }

    // Offline + downloaded book: use local track metadata
    if (!isOnline.value && downloads.isBookDownloaded(book.id)) {
      const meta = downloads.meta.value.books[book.id]
      if (meta?.tracks) {
        tracks.value = meta.tracks.map(({ filename, path = '' }, i) => ({ index: i, filename, path, duration: 0 }))
        playingOffline.value = true
      }
    } else {
      try {
        const res = isUserBook ? await api.getUserBookTracks(book.id) : await api.getBookTracks(book.id)
        if (loadOpId !== opId) return
        if (isUserBook) {
          const order = await followChapters(book.id, res.tracks, true)
          if (loadOpId !== opId) return
          if (pendingPosition) {
            const now = order.indexOf(pendingPosition.trackIndex)
            pendingPosition = now < 0 ? null : { ...pendingPosition, trackIndex: now }
          }
          const chosen = startTrackIndex ?? 0
          if (startTrackIndex !== undefined) startTrackIndex = order.indexOf(chosen)
          tracks.value = res.tracks
          if (startTrackIndex === -1) return sayMissing({ track_index: chosen })
        } else {
          tracks.value = res.tracks
          // Cache for offline
          localData.setTrackMeta(book.id, res.tracks).catch(() => {})
        }
      } catch {
        // Offline fallback — try cached track metadata
        const cached = await localData.getTrackMeta(book.id)
        if (loadOpId !== opId) return
        if (cached && cached.length) {
          tracks.value = cached
        } else {
          throw new Error('No tracks available offline')
        }
      }
    }
    if (isUserBook) {
      chaptersRead.set(book.id, tracks.value)
      chaptersOf = book.id
    }

    // Guard: if book has no tracks, show error and stop
    if (tracks.value.length === 0) {
      audioError.value = true
      isLoading.value = false
      return
    }

    // Restore saved position (skip if explicit startTrackIndex given)
    let pos: PlaybackPosition = {
      track_index: startTrackIndex ?? 0,
      position: startTrackIndex !== undefined && Number.isFinite(startSeconds) && startSeconds >= 0 ? startSeconds : 0,
    }
    if (startTrackIndex === undefined) {
      if (useAuth().isLoggedIn.value) await meetPlace(book.id, { opening: true }).catch(() => {})
      const kept = await keptPlace(book.id)
      if (loadOpId !== opId) return
      if (kept) openFrom(book.id, kept)
      pos = here(book.id, kept) ?? pos
    }
    if (isUserBook && !settleChapter(book.id, startTrackIndex !== undefined)) return
    const start = openAt(book.id, placeOf(pos))
    const a = ensureAudio()
    const src = await resolveAudioSrc(book.id, start.trackIndex)
    if (loadOpId !== opId) return
    if (openSource(a, src)) startAt(a, start.seekPos, opId)

    await loadArtwork(book)
    if (loadOpId !== opId) return
    updateMediaSession()
    preloadNextTrack()
  } catch {
    if (loadOpId === opId) {
      stopNativeExpectation()
      if (nativeActive.value) {
        nativeActive.value = false
        void nativeCommand('clear').catch(() => {})
        keepSleepTimer()
      }
      failAudio()
    }
  } finally {
    if (loadOpId === opId) {
      nativeSwitching = false
      isOpening = false
    }
  }
}

async function playTrack(index: number, seekTo?: number) {
  manualPause = null
  if (!currentBook.value || index < 0 || index >= tracks.value.length) return
  if (chapterMissing.value) return loadBook(currentBook.value, index, true, seekTo ?? 0)
  if (isOpening) return loadBook(currentBook.value, index, true, seekTo ?? 0, isFullscreen.value)
  chosenIn = currentBook.value.id
  if (nativeActive.value) {
    if (index >= nativePlaylistCount) {
      await loadBook(currentBook.value, index, true, seekTo ?? 0)
    } else {
      await nativeCommand('seek', seekTo ?? 0, index)
      await nativeCommand('play')
      nativeRequested = true
    }
    return
  }

  await openTrack(index, seekTo ?? 0, true)
}

/** Without autoplay the chapter waits at `seekTo`. A negative `seekTo` counts from the end of the chapter. */
async function openTrack(index: number, seekTo: number, isPlayed: boolean) {
  if (!currentBook.value) return
  const opId = ++playOpId
  stopPlaybackIntent()
  if (isPlayed) playbackIntent.start()

  savePosition()
  bookFinished.value = false

  // Stop current audio immediately — no overlap between tracks (AIMP-style)
  const a = ensureAudio()
  a.pause()
  isSwitching = true

  // Counted from the end, the place is not known until the chapter loads: the last saved place stays
  pendingPosition = { bookId: currentBook.value.id, trackIndex: index, position: seekTo < 0 ? Infinity : seekTo }
  currentTrackIndex.value = index
  showTarget(index, seekTo)
  audioError.value = false
  isLoading.value = true

  let src = nextTrackIndex === index ? nextTrackUrl : null
  if (!src) {
    src = await resolveAudioSrc(currentBook.value.id, index)
    if (playOpId !== opId) return // stale — newer operation started
  }
  nextTrackUrl = null
  nextTrackIndex = null

  // Play or Pause may have been pressed meanwhile
  const { token } = playbackIntent
  const autoplay = playbackIntent.allows(token)
  if (!openSource(a, src)) return updateMediaSession()

  const start = () => {
    playWithFocus(a, token).catch((e) => {
      if (playOpId === opId) sayNotPlayed(e)
    })
  }
  if (seekTo !== 0) {
    // Seek after metadata loads, THEN play
    const onLoaded = () => {
      a.removeEventListener('loadedmetadata', onLoaded)
      if (playOpId !== opId) return // stale — don't seek or play
      // Played from its very end, audio replays the chapter
      const length = Number.isFinite(a.duration) ? a.duration : 0
      const chosen = seekTo < 0 ? length + seekTo : seekTo
      const place = Math.max(0, length ? Math.min(chosen, length - CHAPTER_END) : chosen)
      a.currentTime = place
      currentTime.value = place
      if (autoplay) return start()
      pendingPosition = null
      savePosition()
    }
    a.addEventListener('loadedmetadata', onLoaded)
  } else if (autoplay) {
    start()
  } else {
    isLoading.value = false
    pendingPosition = null
    savePosition()
  }
  if (!autoplay) isPlaying.value = false
  updateMediaSession()
  preloadNextTrack()
}

const startOver = () => jumpTo(0)

function play() {
  if (currentBook.value) markListening(currentBook.value.id, bookFinished.value).catch(() => {})
  if (bookFinished.value) {
    void playTrack(hasNextTrack() ? currentTrackIndex.value + 1 : 0)
    return
  }
  if (nativeActive.value) {
    if (!nativeRequested || audioError.value) {
      const paused = manualPause
      manualPause = null
      if (
        paused &&
        paused.bookId === currentBook.value?.id &&
        paused.track === currentTrackIndex.value &&
        Math.abs(currentTime.value - paused.position) < 0.5 &&
        localStorage.getItem(STORAGE.SMART_REWIND) === 'true'
      ) {
        const rewind = rewindAfterPause(Date.now() - paused.at)
        if (rewind > 0) issueNative('seek', Math.max(0, currentTime.value - rewind))
      }
      nativeRequested = true
      issueNative(audioError.value ? 'retry' : 'play')
    }
    return
  }
  if (audioError.value) {
    retryAudio()
    return
  }
  const a = ensureAudio()
  if (isSwitching) return void playbackIntent.start()
  if (!a.src || !a.paused || startPending?.token === playbackIntent.token) return
  const paused = manualPause
  manualPause = null
  if (
    paused &&
    currentBook.value?.id === paused.bookId &&
    currentTrackIndex.value === paused.track &&
    Math.abs(a.currentTime - paused.position) < 0.5 &&
    localStorage.getItem(STORAGE.SMART_REWIND) === 'true'
  ) {
    const seconds = rewindAfterPause(Date.now() - paused.at)
    if (seconds > 0) seek(Math.max(0, a.currentTime - seconds))
  }
  const token = playbackIntent.start()
  trackEvent('player_play')
  trackFirstAudio()
  playWithFocus(a, token).catch(sayNotPlayed)
}

function pause() {
  if (nativeActive.value) {
    if (currentBook.value && nativeRequested) {
      manualPause = {
        bookId: currentBook.value.id,
        track: currentTrackIndex.value,
        at: Date.now(),
        position: currentTime.value,
      }
    }
    nativeRequested = false
    issueNative('pause')
    return
  }
  stopPlaybackIntent()
  if (!audio || audio.paused) return
  trackEvent('player_pause')
  if (currentBook.value && !isLoading.value) {
    manualPause = {
      bookId: currentBook.value.id,
      track: currentTrackIndex.value,
      at: Date.now(),
      position: audio.currentTime,
    }
  }
  audio.pause()
}

function togglePlay() {
  if (nativeActive.value) {
    if (nativeRequested && !audioError.value) pause()
    else play()
    return
  }
  if (startPending?.token === playbackIntent.token) pause()
  else if (audioError.value || !audio || audio.paused) play()
  else pause()
}

/** At the end of the book the phone engine still wants to play: a seek alone would start it */
function seekNative(time: number, index?: number) {
  if (bookFinished.value) issueNative('pause')
  issueNative('seek', time, index)
}

function seek(sec: number) {
  if (!isFinite(sec) || chapterMissing.value || isSwitching) return
  manualPause = null
  if (nativeActive.value) {
    const target = Math.max(0, Math.min(sec, duration.value || Infinity))
    currentTime.value = target
    seekNative(target)
    return
  }
  const a = ensureAudio()
  a.currentTime = Math.max(0, Math.min(sec, a.duration || 0))
  currentTime.value = a.currentTime
  bookFinished.value = false
  if (!pendingPosition) savePosition()
  // The chapter is loaded but not played yet: the place the listener chose replaces the one it opened at
  else if (a.duration > 0 && !isLoading.value) settlePosition()
}

function startSeek() {
  isSeeking = true
}

function endSeek(sec: number) {
  if (Math.abs(sec - currentTime.value) > FAR_JUMP) offerReturn()
  seek(sec)
  // Always clear — even if seek throws, seeking must not stay locked
  isSeeking = false
}

function hasNextTrack(): boolean {
  // Narration can publish more chapters while the listener is playing an earlier one.
  if (currentBook.value?.id.startsWith('fs:')) {
    const book = useFileScanner().getFsBook(currentBook.value.id)
    if (book && book.tracks.length > tracks.value.length) {
      activeEdition = null // A growing narration is a different edition; re-identify it once complete.
      tracks.value = book.tracks.map((track) => ({ ...track }))
    }
  }
  return currentTrackIndex.value < tracks.value.length - 1
}

function nextTrack() {
  if (chapterMissing.value || isOpening) return
  if (hasNextTrack()) {
    playTrack(currentTrackIndex.value + 1)
  } else {
    // End of book
    if (nativeActive.value) {
      pause()
      return
    }
    stopPlaybackIntent()
    ensureAudio().pause()
    isPlaying.value = false
    savePosition()
  }
}

function prevTrack() {
  if (chapterMissing.value || isOpening) return
  // If more than 3 sec into track, restart it; otherwise go to previous
  if (currentTime.value > 3) {
    seek(0)
  } else if (currentTrackIndex.value > 0) {
    playTrack(currentTrackIndex.value - 1)
  }
}

function setVolume(v: number) {
  if (!isFinite(v)) return
  volume.value = Math.max(0, Math.min(1, v))
  if (nativeActive.value) issueNative('volume', volume.value)
  else if (audio) audio.volume = volume.value
  localStorage.setItem(STORAGE.VOLUME, String(volume.value))
}

function setPlaybackRate(rate: number) {
  if (!isFinite(rate) || rate < 0.25 || rate > 4) return
  saveBookRate(currentBook.value?.id, rate)
  playAtRate(rate)
}

/** The book goes back to the speed of all books */
function resetPlaybackRate() {
  if (!currentBook.value) return
  forgetBookRate(currentBook.value.id)
  playAtRate(bookRate())
}

function playAtRate(rate: number) {
  playbackRate.value = rate
  hasOwnRate.value = isOwnRate(currentBook.value?.id)
  if (nativeActive.value) issueNative('speed', rate)
  else applyRate()
  updatePositionState()
}

/** The player moves as it is: what plays goes on, what is paused stays paused */
function moveTo(index: number, time: number) {
  if (currentBook.value && (chapterMissing.value || isOpening)) {
    return void loadBook(currentBook.value, index, isPlayWanted(), time, isFullscreen.value)
  }
  if (index === currentTrackIndex.value) return seek(time)
  manualPause = null
  if (nativeActive.value) {
    if (index < nativePlaylistCount) seekNative(time, index)
    else if (currentBook.value) void loadBook(currentBook.value, index, nativeRequested, time)
    return
  }
  const playing = isPlayWanted() && (isLoading.value || !ensureAudio().paused)
  void openTrack(index, time, playing)
}

let returnToast: number | undefined

/** Before a jump the listener may not have meant: a toast names the place being left and leads back to it */
function offerReturn() {
  if (chapterMissing.value) return
  const { trackIndex, position } = pendingPosition ?? {
    trackIndex: currentTrackIndex.value,
    position: currentTime.value,
  }
  offerPlace(trackIndex, position)
}

function offerPlace(trackIndex: number, position: number, goBack = () => moveTo(trackIndex, position)) {
  const bookId = currentBook.value?.id
  const track = tracks.value[trackIndex]
  if (!bookId || !track) return
  if (returnToast !== undefined) toast.remove(returnToast)
  returnToast = toast.add(`${chapterTitle(track.filename, trackIndex)} · ${formatTime(position)}`, 'info', {
    label: t('player.goBack'),
    run: () => {
      if (currentBook.value?.id === bookId) goBack()
    },
  })
}

/** The listener chose a chapter, which plays from its start, or a bookmark at `time` */
function jumpTo(index: number, time?: number) {
  if (chapterMissing.value || isOpening) return void playTrack(index, time)
  const sameChapter = index === currentTrackIndex.value
  if (!sameChapter || Math.abs((time ?? 0) - currentTime.value) > FAR_JUMP) offerReturn()
  if (!sameChapter || time === undefined) {
    if (currentBook.value) markListening(currentBook.value.id, !index && time === undefined).catch(() => {})
    return void playTrack(index, time)
  }
  chosenIn = currentBook.value?.id
  seek(time)
}

/** 0 while it is not known: files on the device tell their length when they are first opened */
const lengthOf = (index: number) =>
  (index === currentTrackIndex.value && duration.value) || tracks.value[index]?.duration || 0

function skipForward(seconds = 15) {
  if (chapterMissing.value) return
  if (!nativeActive.value && (!audio || isLoading.value)) return
  let index = currentTrackIndex.value
  let time = currentTime.value + seconds
  let length = lengthOf(index)
  if (hasNextTrack()) {
    while (length > 0 && time >= length && index < tracks.value.length - 1) {
      time -= length
      length = lengthOf(++index)
    }
  }
  if (nativeActive.value || !audio || !length || time < length) {
    moveTo(index, time)
  } else {
    stopPlaybackIntent()
    audio.pause()
    seek(audio.duration)
    finishBook()
  }
}

function skipBackward(seconds = 15) {
  if (chapterMissing.value) return
  if (!nativeActive.value && (!audio || isLoading.value)) return
  let index = currentTrackIndex.value
  let time = currentTime.value - seconds
  while (time < 0 && index > 0) {
    const length = lengthOf(--index)
    if (!length) {
      // The audio element tells the length once the chapter loads; the phone engine takes only a place from the start
      if (nativeActive.value) moveTo(currentTrackIndex.value, 0)
      else moveTo(index, time)
      return
    }
    time += length
  }
  moveTo(index, Math.max(0, time))
}

function stopSleepClock() {
  if (sleepTimerId) clearTimeout(sleepTimerId)
  sleepTimerId = null
  sleepAtTrackEnd = false
}

/** Each of the engines has its own clock, and a new book stops that of the phone engine */
function keepSleepTimer() {
  if (sleepTimer.value !== null) setSleepTimer(sleepTimer.value || -1)
}

function setSleepTimer(minutes: number | null) {
  if (nativeActive.value) {
    if (minutes !== null && (!Number.isFinite(minutes) || minutes < -1)) return
    sleepTimer.value = minutes === -1 ? 0 : minutes
    issueNative('sleep', minutes === null ? -2 : Math.ceil(minutes))
    return
  }
  stopSleepClock()
  if (minutes === null) {
    sleepTimer.value = null
    return
  }
  if (minutes === -1) {
    // Pause at end of current track (flag checked in main ended handler)
    sleepAtTrackEnd = true
    sleepTimer.value = 0
    return
  }
  if (!isFinite(minutes) || minutes < 0) return
  sleepTimer.value = Math.ceil(minutes)
  // Countdown every minute
  const tick = () => {
    if (sleepTimer.value === null) return
    sleepTimer.value--
    if (sleepTimer.value <= 0) {
      sleepTimer.value = null
      stopPlaybackIntent()
      ensureAudio().pause()
    } else {
      sleepTimerId = setTimeout(tick, 60_000)
    }
  }
  sleepTimerId = setTimeout(tick, 60_000)
}

/** More minutes on the timer that is already counting down */
function extendSleepTimer(minutes: number) {
  if (!sleepTimer.value) return
  if (nativeActive.value) setSleepTimer(sleepTimer.value + minutes)
  else sleepTimer.value += minutes
}

function openFullscreen() {
  isFullscreen.value = true
}

/** The listener corrected the title/author of a book: the player and its notification follow */
function renameBook(id: string, title: string, author: string) {
  const book = currentBook.value
  if (book?.id !== id) return
  currentBook.value = { ...book, title, author }
  updateMediaSession()
  rememberLastPlayed({ id, title, author })
}

/**
 * The chapters of the listener's book on the server as they are now: they may have been moved, renamed or deleted,
 * here or on another device. What is kept here about them follows their files. Returns `order[new] = old`.
 * `opening`: the player takes the list by itself.
 */
function followChapters(bookId: string, now: Track[], opening = false): Promise<number[]> {
  return exclusive('leerio-chapters', async () => {
    const before = (await localData.getTrackMeta(bookId).catch(() => undefined)) ?? now
    const order = orderOf(before, now)
    const isMoved = order.length !== before.length || order.some((from, to) => from !== to)
    const inPlayer = !opening && currentBook.value?.id === bookId && chaptersOf === bookId ? tracks.value : []
    const ofPlayer = orderOf(inPlayer, now)
    if (inPlayer.length && currentTrack.value && !ofPlayer.includes(currentTrackIndex.value)) closePlayer()
    if (isMoved) await localData.moveChapters(bookId, order, ownNames(now), ownNames(before))
    chaptersRead.set(bookId, now)
    const isChanged = now.length !== inPlayer.length || now.some((t, i) => t.filename !== inPlayer[i]!.filename)
    if (inPlayer.length && (isChanged || ofPlayer.some((from, to) => from !== to))) reorderTracks(bookId, ofPlayer, now)
    await localData.setTrackMeta(bookId, now).catch(() => {})
    await downloads.followChapters(bookId, now).catch(() => {})
    if (isMoved) recordsChanged()
    return order
  })
}

/** Chapters of a book of the server; without a connection, the listener's own as they were last read */
export async function readChapters(bookId: string): Promise<Track[]> {
  if (!isUploadedBook(bookId)) return (await api.getBookTracks(bookId)).tracks
  try {
    const { tracks: now } = await api.getUserBookTracks(bookId)
    await followChapters(bookId, now)
    return now
  } catch (e) {
    const kept = e instanceof ApiError ? undefined : await localData.getTrackMeta(bookId).catch(() => undefined)
    if (!kept) throw e
    return kept
  }
}

/**
 * The chapters of a device book have changed (`order[new] = old`, -1 for an added one): what plays goes on under
 * its new number. The chapter that plays is not removed under the player: close it first.
 */
function reorderTracks(id: string, order: number[], next = order.map((from) => tracks.value[from]!)) {
  if (currentBook.value?.id !== id || !tracks.value.length) return
  const isOpen = !!currentTrack.value
  if (isOpen && !order.includes(currentTrackIndex.value)) return
  tracks.value = next.map((track, index) => ({ ...track, index }))
  // The chapter is not here: the listener chooses another one from the new list
  if (!isOpen) return
  currentTrackIndex.value = order.indexOf(currentTrackIndex.value)
  if (pendingPosition) pendingPosition.trackIndex = order.indexOf(pendingPosition.trackIndex)
  if (currentTrackIndex.value < order.length - 1) bookFinished.value = false
  if (manualPause) manualPause.track = order.indexOf(manualPause.track)
  nextTrackUrl = null
  nextTrackIndex = null
  savePosition()
  // The phone engine knows the chapters by their numbers in the list it was given
  if (nativeActive.value && id.startsWith('fs:')) {
    return void loadBook(currentBook.value, currentTrackIndex.value, nativeRequested, currentTime.value, false)
  }
  updateMediaSession()
  void preloadNextTrack()
}

function closeFullscreen() {
  isFullscreen.value = false
}

function closePlayer() {
  manualPause = null
  // Cancel all in-flight async operations
  stopPlaybackIntent()
  loadOpId++
  playOpId++
  savePosition()
  if (nativeActive.value || nativeSwitching) {
    nativeActive.value = false
    nativeRequested = false
    stopNativeExpectation()
    nativeSwitching = true
    const closingOp = loadOpId
    void nativeCommand('clear')
      .catch(() => toast.error(t('player.playbackError')))
      .finally(() => {
        if (loadOpId === closingOp) nativeSwitching = false
      })
  }
  pendingPosition = null
  bookFinished.value = false
  dropArtwork()
  if (activeSessionBook) {
    api.stopSession(activeSessionBook).catch(() => {})
    activeSessionBook = null
  }
  stopSaveTimer()
  for (const job of pendingServerSaves.values()) {
    clearTimeout(job.timer)
    job.send()
  }
  pendingServerSaves.clear()
  activeEdition = null
  setSleepTimer(null)
  nextTrackUrl = null
  nextTrackIndex = null
  isSeeking = false
  audioError.value = false
  chapterMissing.value = ''
  dropSource()
  isPlaying.value = false
  isPlayerVisible.value = false
  isFullscreen.value = false
  currentBook.value = null
  tracks.value = []
  currentTrackIndex.value = 0
  currentTime.value = 0
  duration.value = 0
}

async function preloadNextTrack() {
  if (preloadInProgress || !currentBook.value) return
  // No preload for filesystem books on web (no Capacitor)
  if (currentBook.value.id.startsWith('fs:') && !Capacitor.isNativePlatform()) return
  preloadInProgress = true
  const bookId = currentBook.value.id
  const currentLoadOp = loadOpId
  const trackList = tracks.value
  const nextIdx = currentTrackIndex.value + 1
  if (nextIdx >= tracks.value.length) {
    nextTrackUrl = null
    nextTrackIndex = null
    preloadInProgress = false
    return
  }
  try {
    const url = await resolveAudioSrc(bookId, nextIdx)
    // Only apply if book, load operation and order of chapters haven't changed during async resolve
    if (currentBook.value?.id === bookId && loadOpId === currentLoadOp && tracks.value === trackList && url) {
      nextTrackUrl = url
      nextTrackIndex = nextIdx
    }
  } catch {
    nextTrackUrl = null
    nextTrackIndex = null
  } finally {
    preloadInProgress = false
  }
}

async function openAgain(book: Book) {
  const opId = loadOpId
  isLoading.value = true
  chapterGone.value = ''
  await readFolder(book.id).catch(() => {})
  if (loadOpId === opId && currentBook.value?.id === book.id)
    await loadBook(book, undefined, true, 0, isFullscreen.value)
}

function retryAudio() {
  if (nativeSwitching && currentBook.value && !chapterMissing.value) {
    return void loadBook(currentBook.value, currentTrackIndex.value, true, currentTime.value)
  }
  if (nativeActive.value) {
    nativeRequested = true
    issueNative('retry')
    return
  }
  if (!currentBook.value) return
  // The list of chapters never came
  if (!tracks.value.length || chapterMissing.value) {
    return void loadBook(currentBook.value, undefined, true, 0, isFullscreen.value)
  }
  // The file may stand in its folder under another name
  if (chapterGone.value) return void openAgain(currentBook.value)
  // The address is asked again: the first one may have been taken without a connection
  const place = pendingPosition?.position ?? currentTime.value
  void openTrack(currentTrackIndex.value, Number.isFinite(place) ? place : -CHAPTER_END, true)
}

function skipErrorTrack() {
  if (chapterMissing.value) return void playTrack(0)
  audioError.value = false
  nextTrack()
}

// ── Export ───────────────────────────────────────────────────────────────────

export function usePlayer() {
  return {
    // State
    currentBook,
    tracks,
    currentTrackIndex,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    volume,
    isPlayerVisible,
    playingOffline,
    playbackRate,
    sleepTimer,
    isFullscreen,
    audioError,
    hasOwnRate,
    resetPlaybackRate,
    startOver,
    bookFinished,

    // Computed
    playbackErrorText,
    errorPlaces,
    chapterMissing,
    currentTrack,
    totalDuration,
    totalElapsed,
    overallProgress,
    lengthKnown,
    shownTime,
    playerState,

    // Actions
    loadBook,
    playTrack,
    jumpTo,
    togglePlay,
    seek,
    startSeek,
    endSeek,
    nextTrack,
    prevTrack,
    setVolume,
    skipForward,
    skipBackward,
    setPlaybackRate,
    setSleepTimer,
    extendSleepTimer,
    openFullscreen,
    closeFullscreen,
    renameBook,
    reorderTracks,
    followChapters,
    closePlayer,
    retryAudio,
    skipErrorTrack,

    // Native device engine (explicitly enabled in Settings)
    nativeActive,
    returnToFormer,
    restoreNative,
    configureNative,
    syncNativeLibrary,

    // Helpers
    formatTime,
  }
}
