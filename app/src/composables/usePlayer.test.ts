import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ── Mocks (before importing usePlayer) ─────────────────────────────────────

vi.mock('../api', () => ({
  apiUrl: (path: string) => path,
  api: {
    getBookTracks: vi.fn(),
    getPlaybackPosition: vi.fn(),
    setPlaybackPosition: vi.fn().mockResolvedValue(undefined),
    forgetPlaybackPosition: vi.fn(),
    startSession: vi.fn().mockResolvedValue(undefined),
    stopSession: vi.fn().mockResolvedValue(undefined),
    getUserBookTracks: vi.fn(),
  },
  audioUrl: vi.fn((_id: string, _idx: number) => 'http://test/audio.mp3'),
  coverUrl: vi.fn((id: string) => `http://test/books/${id}/cover`),
  userBookCoverUrl: vi.fn((slug: string) => `http://test/user/books/${slug}/cover`),
}))

const authState = vi.hoisted(() => ({ loggedIn: false }))
vi.mock('./useAuth', () => ({
  useAuth: () => ({
    isLoggedIn: {
      get value() {
        return authState.loggedIn
      },
    },
  }),
}))

vi.mock('./useDownloads', () => ({
  useDownloads: () => ({
    isNative: { value: false },
    isBookDownloaded: () => false,
    isTrackDownloaded: () => false,
    getLocalAudioUrl: vi.fn(),
    meta: { value: { books: {} } },
    coverOf: () => undefined,
  }),
}))

const localBook = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('./useLocalBooks', () => ({
  useLocalBooks: () => ({
    getLocalBook: () => localBook.value,
    getLocalAudioUrl: vi.fn(async (id: string, index: number) => `blob:${id}/${index}`),
  }),
}))

const store = vi.hoisted(() => ({ statuses: {} as Record<string, string>, progress: {} as Record<string, number> }))
const syncRecords = vi.hoisted(() => vi.fn())
vi.mock('./useRecords', () => ({ syncRecords }))
vi.mock('./useLocalData', () => ({
  isPersonal: (id: string) => !id.startsWith('lb:'),
  isFolderBook: (id: string) => id.startsWith('fs:'),
  hasServerRecords: (id: string) => /^(\d+$|fs:)/.test(id),
  useLocalData: () => ({
    setPosition: vi.fn().mockResolvedValue(undefined),
    getPosition: vi.fn().mockResolvedValue(undefined),
    setProgress: async (id: string, pct: number) => void (store.progress[id] = pct),
    getProgress: vi.fn().mockResolvedValue(undefined),
    getRecord: async (_kind: string, id: string) => store.statuses[id],
    getTrackMeta: vi.fn().mockResolvedValue(undefined),
    setTrackMeta: vi.fn().mockResolvedValue(undefined),
  }),
}))

vi.mock('./useBookStatus', () => ({
  useBookStatus: () => ({ saveStatus: async (id: string, status: string) => void (store.statuses[id] = status) }),
}))

const outside = vi.hoisted(() => ({ offer: vi.fn(), isOnline: { value: true }, sayError: vi.fn() }))
vi.mock('./useNetwork', async () => {
  outside.isOnline = (await import('vue')).ref(true)
  return { useNetwork: () => ({ isOnline: outside.isOnline }) }
})

vi.mock('./useToast', () => ({
  useToast: () => ({
    toasts: { value: [] },
    add: outside.offer,
    success: vi.fn(),
    error: outside.sayError,
    info: vi.fn(),
    warning: vi.fn(),
  }),
}))

vi.mock('./useTelemetry', () => ({
  useTracking: () => ({
    track: vi.fn(),
    trackFirstAudio: vi.fn(),
  }),
}))

// Stub MediaMetadata (not available in JSDOM)
vi.stubGlobal(
  'MediaMetadata',
  class MediaMetadata {
    title?: string
    artist?: string
    album?: string
    artwork?: { src: string; sizes: string; type: string }[]
    constructor(init: Record<string, unknown>) {
      Object.assign(this, init)
    }
  },
)

// Stub HTMLAudioElement
function createMockAudio() {
  let _src = ''
  let _currentTime = 0
  let _duration = 0
  let _paused = true
  let _volume = 1
  let _playbackRate = 1
  /** The browser does this for every new source */
  const reset = () => (_playbackRate = audio.defaultPlaybackRate)
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {}

  const audio = {
    defaultPlaybackRate: 1,
    error: null as { code: number } | null,
    get src() {
      return _src
    },
    set src(v: string) {
      _src = v
      reset()
    },
    get currentTime() {
      return _currentTime
    },
    set currentTime(v: number) {
      _currentTime = v
    },
    get duration() {
      return _duration
    },
    set duration(v: number) {
      _duration = v
    },
    get paused() {
      return _paused
    },
    get volume() {
      return _volume
    },
    set volume(v: number) {
      _volume = v
    },
    get playbackRate() {
      return _playbackRate
    },
    set playbackRate(v: number) {
      _playbackRate = v
    },
    load: vi.fn(reset),
    play: vi.fn(() => {
      _paused = false
      return Promise.resolve()
    }),
    pause: vi.fn(() => {
      _paused = true
    }),
    addEventListener: vi.fn((evt: string, fn: (...args: unknown[]) => void) => {
      ;(listeners[evt] ??= []).push(fn)
    }),
    removeEventListener: vi.fn((evt: string, fn: (...args: unknown[]) => void) => {
      listeners[evt] = (listeners[evt] ?? []).filter((f) => f !== fn)
    }),
    _emit(evt: string) {
      ;(listeners[evt] ?? []).forEach((fn) => fn())
    },
    _setDuration(d: number) {
      _duration = d
    },
    _listeners: listeners,
  }
  return audio
}

// Create once — the module's singleton `audio` will hold this reference permanently
const mockAudio = createMockAudio()

vi.stubGlobal('Audio', function () {
  return mockAudio
})

import { computed } from 'vue'
import { bookRate, saveBookRate } from '../utils/listeningPreferences'
import { useFileScanner } from './useFileScanner'
import i18n from '../i18n'
import { api } from '../api'
import {
  forgetPlaceElsewhere,
  formerPosition,
  meetPlace,
  resumePosition,
  takeRemotePosition,
  usePlayer,
} from './usePlayer'

describe('usePlayer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    authState.loggedIn = false
    localStorage.clear()
    // Reset player state
    const p = usePlayer()
    p.closePlayer()
    // Reset mock call counts but keep the same object reference
    mockAudio.load.mockClear()
    mockAudio.play.mockClear()
    mockAudio.pause.mockClear()
    mockAudio.addEventListener.mockClear()
    mockAudio.removeEventListener.mockClear()
    mockAudio._setDuration(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ── formatTime ──────────────────────────────────────────────────────────
  describe('formatTime', () => {
    it('formats 0 as 0:00', () => {
      expect(usePlayer().formatTime(0)).toBe('0:00')
    })

    it('formats 65 seconds as 1:05', () => {
      expect(usePlayer().formatTime(65)).toBe('1:05')
    })

    it('counts hours', () => {
      expect(usePlayer().formatTime(3661)).toBe('1:01:01')
      expect(usePlayer().formatTime(5400)).toBe('1:30:00')
      expect(usePlayer().formatTime(3599.9)).toBe('59:59')
    })

    it('returns 0:00 for NaN', () => {
      expect(usePlayer().formatTime(NaN)).toBe('0:00')
    })

    it('returns 0:00 for Infinity', () => {
      expect(usePlayer().formatTime(Infinity)).toBe('0:00')
    })

    it('returns 0:00 for negative values', () => {
      expect(usePlayer().formatTime(-5)).toBe('0:00')
      expect(usePlayer().formatTime(-100)).toBe('0:00')
    })
  })

  // ── seek ────────────────────────────────────────────────────────────────
  describe('seek', () => {
    it('clamps to 0 when seeking negative', () => {
      const p = usePlayer()
      // Need to init audio first
      p.setVolume(1) // force ensureAudio on next real action
      mockAudio._setDuration(100)
      p.seek(-10)
      expect(p.currentTime.value).toBe(0)
    })

    it('clamps to duration when seeking past end', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.seek(200)
      expect(p.currentTime.value).toBe(100)
    })

    it('seeks to exact time within range', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.seek(50)
      expect(p.currentTime.value).toBe(50)
    })
  })

  // ── setVolume ───────────────────────────────────────────────────────────
  describe('setVolume', () => {
    it('clamps volume to 0', () => {
      const p = usePlayer()
      p.setVolume(-0.5)
      expect(p.volume.value).toBe(0)
    })

    it('clamps volume to 1', () => {
      const p = usePlayer()
      p.setVolume(1.5)
      expect(p.volume.value).toBe(1)
    })

    it('sets volume within range', () => {
      const p = usePlayer()
      p.setVolume(0.5)
      expect(p.volume.value).toBe(0.5)
    })

    it('persists volume to localStorage', () => {
      const p = usePlayer()
      p.setVolume(0.3)
      expect(localStorage.getItem('leerio_volume')).toBe('0.3')
    })
  })

  // ── setPlaybackRate ─────────────────────────────────────────────────────
  describe('setPlaybackRate', () => {
    it('persists to localStorage', () => {
      const p = usePlayer()
      p.setPlaybackRate(1.5)
      expect(p.playbackRate.value).toBe(1.5)
      expect(localStorage.getItem('leerio_playback_rate')).toBe('1.5')
    })
  })

  // ── track navigation ───────────────────────────────────────────────────
  describe('prevTrack', () => {
    it('restarts track if >3s in', () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 60 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 1
      p.currentTime.value = 10
      mockAudio._setDuration(60)
      p.prevTrack()
      expect(p.currentTime.value).toBe(0)
      // Still on same track
      expect(p.currentTrackIndex.value).toBe(1)
    })
  })

  describe('nextTrack', () => {
    it('pauses at end of book (last track)', () => {
      const p = usePlayer()
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 60 }]
      p.currentTrackIndex.value = 0
      p.currentBook.value = {
        id: 'test',
        folder: '',
        category: '',
        author: '',
        title: 'Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      mockAudio._setDuration(60)
      p.nextTrack()
      expect(p.isPlaying.value).toBe(false)
    })
  })

  // ── skipForward / skipBackward ──────────────────────────────────────────
  describe('skipForward', () => {
    it('seeks forward by default 15s', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.currentTime.value = 10
      p.isLoading.value = false
      p.skipForward()
      expect(p.currentTime.value).toBe(25)
    })

    it('goes to next track if skip exceeds duration', async () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 20 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 0
      p.currentBook.value = {
        id: 'test',
        folder: '',
        category: '',
        author: '',
        title: 'Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      mockAudio._setDuration(20)
      p.currentTime.value = 10
      p.isLoading.value = false
      p.skipForward()
      // nextTrack → playTrack is async (resolveAudioSrc), flush microtasks
      await vi.advanceTimersByTimeAsync(0)
      expect(p.currentTrackIndex.value).toBe(1)
    })
  })

  describe('skipBackward', () => {
    it('seeks backward by default 15s', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.currentTime.value = 30
      p.isLoading.value = false
      p.skipBackward()
      expect(p.currentTime.value).toBe(15)
    })

    it('clamps to 0 if skip goes negative on first track', () => {
      const p = usePlayer()
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 60 }]
      p.currentTrackIndex.value = 0
      mockAudio._setDuration(60)
      p.currentTime.value = 5
      p.isLoading.value = false
      p.skipBackward()
      expect(p.currentTime.value).toBe(0)
    })
  })

  // ── sleep timer ─────────────────────────────────────────────────────────
  describe('setSleepTimer', () => {
    it('sets countdown timer', () => {
      const p = usePlayer()
      p.setSleepTimer(5)
      expect(p.sleepTimer.value).toBe(5)
    })

    it('counts down each minute', () => {
      const p = usePlayer()
      p.setSleepTimer(3)
      vi.advanceTimersByTime(60_000)
      expect(p.sleepTimer.value).toBe(2)
      vi.advanceTimersByTime(60_000)
      expect(p.sleepTimer.value).toBe(1)
    })

    it('pauses audio when timer reaches 0', () => {
      const p = usePlayer()
      p.setSleepTimer(1)
      mockAudio.pause.mockClear()
      vi.advanceTimersByTime(60_000)
      expect(p.sleepTimer.value).toBe(null)
      expect(mockAudio.pause).toHaveBeenCalled()
    })

    it('cancels timer with null', () => {
      const p = usePlayer()
      p.setSleepTimer(5)
      p.setSleepTimer(null)
      expect(p.sleepTimer.value).toBe(null)
    })
  })

  // ── computed: totalDuration / totalElapsed / overallProgress ───────────
  describe('computed properties', () => {
    it('totalDuration sums all track durations', () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 100 },
        { index: 1, filename: 'b.mp3', path: '', duration: 200 },
        { index: 2, filename: 'c.mp3', path: '', duration: 150 },
      ]
      expect(p.totalDuration.value).toBe(450)
    })

    it('totalElapsed = sum of prior tracks + currentTime', () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 100 },
        { index: 1, filename: 'b.mp3', path: '', duration: 200 },
        { index: 2, filename: 'c.mp3', path: '', duration: 150 },
      ]
      p.currentTrackIndex.value = 2
      p.currentTime.value = 50
      expect(p.totalElapsed.value).toBe(350) // 100 + 200 + 50
    })

    it('overallProgress is 0 when no tracks', () => {
      const p = usePlayer()
      p.tracks.value = []
      expect(p.overallProgress.value).toBe(0)
    })

    it('overallProgress computes percentage', () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 100 },
        { index: 1, filename: 'b.mp3', path: '', duration: 100 },
      ]
      p.currentTrackIndex.value = 1
      p.currentTime.value = 0
      // 100/200 = 50%
      expect(p.overallProgress.value).toBe(50)
    })
  })

  // ── closePlayer ─────────────────────────────────────────────────────────
  describe('closePlayer', () => {
    it('resets all state', () => {
      const p = usePlayer()
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 60 }]
      p.currentTrackIndex.value = 0
      p.currentTime.value = 30
      p.isPlayerVisible.value = true
      p.closePlayer()
      expect(p.currentBook.value).toBe(null)
      expect(p.tracks.value).toEqual([])
      expect(p.currentTrackIndex.value).toBe(0)
      expect(p.currentTime.value).toBe(0)
      expect(p.isPlayerVisible.value).toBe(false)
      expect(p.isPlaying.value).toBe(false)
    })
  })

  // ── Media Session ─────────────────────────────────────────────────────
  describe('media session', () => {
    const mockMetadata = vi.fn()
    const mockSetActionHandler = vi.fn()
    const mockSetPositionState = vi.fn()

    let origCreateObjectURL: typeof URL.createObjectURL
    let origRevokeObjectURL: typeof URL.revokeObjectURL

    beforeEach(() => {
      origCreateObjectURL = URL.createObjectURL
      origRevokeObjectURL = URL.revokeObjectURL

      Object.defineProperty(navigator, 'mediaSession', {
        value: {
          _metadata: null,
          get metadata() {
            return this._metadata
          },
          set metadata(v: MediaMetadata) {
            this._metadata = v
            mockMetadata(v)
          },
          setActionHandler: mockSetActionHandler,
          setPositionState: mockSetPositionState,
        },
        writable: true,
        configurable: true,
      })
      mockMetadata.mockClear()
      mockSetActionHandler.mockClear()
      mockSetPositionState.mockClear()
    })

    afterEach(() => {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    })

    const testBook = {
      id: '1',
      folder: 'test',
      category: 'test',
      author: 'Author',
      title: 'Title',
      reader: '',
      path: '',
      progress: 0,
      tags: [] as string[],
      note: '',
    }

    async function setupBookMocks(bookId = '1') {
      const { api } = await import('../api')
      vi.mocked(api.getBookTracks).mockResolvedValue({
        book_id: bookId,
        count: 1,
        tracks: [{ index: 0, filename: '01.mp3', path: '', duration: 60 }],
      })
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({
        track_index: 0,
        position: 0,
      })
    }

    it('fetches cover and creates blob URL on loadBook', async () => {
      await setupBookMocks()

      const mockBlob = new Blob(['fake-image'], { type: 'image/jpeg' })
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          blob: () => Promise.resolve(mockBlob),
          headers: new Headers({ 'Content-Type': 'image/jpeg' }),
        }),
      )

      const mockBlobUrl = 'blob:http://localhost/fake-cover'
      URL.createObjectURL = vi.fn(() => mockBlobUrl)
      URL.revokeObjectURL = vi.fn()

      const p = usePlayer()
      await p.loadBook({ ...testBook, id: '1' })

      expect(mockMetadata).toHaveBeenCalled()
      const metadata = mockMetadata.mock.calls[0]![0]
      expect(metadata.artwork).toEqual([{ src: mockBlobUrl, sizes: '512x512', type: 'image/jpeg' }])
    })

    it('skips artwork when cover is SVG placeholder', async () => {
      await setupBookMocks('2')

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          blob: () => Promise.resolve(new Blob(['<svg></svg>'], { type: 'image/svg+xml' })),
          headers: new Headers({ 'Content-Type': 'image/svg+xml' }),
        }),
      )

      const p = usePlayer()
      await p.loadBook({ ...testBook, id: '2' })

      expect(mockMetadata).toHaveBeenCalled()
      const metadata = mockMetadata.mock.calls[0]![0]
      expect(metadata.artwork).toBeUndefined()
    })

    it('omits artwork when cover fetch fails', async () => {
      await setupBookMocks('3')
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')))

      const p = usePlayer()
      await p.loadBook({ ...testBook, id: '3' })

      expect(mockMetadata).toHaveBeenCalled()
      const metadata = mockMetadata.mock.calls[0]![0]
      expect(metadata.artwork).toBeUndefined()
    })

    it('skips 15 s back from the lock screen, as the player does', async () => {
      await setupBookMocks('4')
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no cover')))

      const p = usePlayer()
      await p.loadBook({ ...testBook, id: '4' })

      const seekbackwardCall = mockSetActionHandler.mock.calls.find((c: unknown[]) => c[0] === 'seekbackward')
      expect(seekbackwardCall).toBeTruthy()

      mockAudio._setDuration(120)
      p.currentTime.value = 50
      p.isLoading.value = false
      seekbackwardCall![1]({})
      expect(p.currentTime.value).toBe(35)
    })

    it('registers seekforward handler with 30s default', async () => {
      await setupBookMocks('5')
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no cover')))

      const p = usePlayer()
      await p.loadBook({ ...testBook, id: '5' })

      const seekforwardCall = mockSetActionHandler.mock.calls.find((c: unknown[]) => c[0] === 'seekforward')
      expect(seekforwardCall).toBeTruthy()

      mockAudio._setDuration(120)
      p.currentTime.value = 20
      p.isLoading.value = false
      seekforwardCall![1]({})
      expect(p.currentTime.value).toBe(50)
    })

    it('system play and pause are idempotent', async () => {
      await setupBookMocks()
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no cover')))
      const p = usePlayer()
      await p.loadBook(testBook)
      const play = mockSetActionHandler.mock.calls.find((c: unknown[]) => c[0] === 'play')![1]
      const pause = mockSetActionHandler.mock.calls.find((c: unknown[]) => c[0] === 'pause')![1]
      mockAudio.play.mockClear()
      mockAudio.pause.mockClear()

      pause()
      pause()
      expect(mockAudio.pause).toHaveBeenCalledTimes(1)
      play()
      play()
      expect(mockAudio.play).toHaveBeenCalledTimes(1)
    })

    it('calls setPositionState on play event', async () => {
      await setupBookMocks('6')
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no cover')))

      const p = usePlayer()
      await p.loadBook({ ...testBook, id: '6' })

      mockSetPositionState.mockClear()
      mockAudio._setDuration(60)
      mockAudio._emit('play')

      expect(mockSetPositionState).toHaveBeenCalledWith({
        duration: 60,
        position: expect.any(Number),
        playbackRate: expect.any(Number),
      })
    })
  })

  // ── Regression: position 0 must not be saved during load ──────────────
  describe('position save guard', () => {
    it('does not save position 0 while loading', async () => {
      const { api } = await import('../api')
      const mockSetPos = api.setPlaybackPosition as ReturnType<typeof vi.fn>
      mockSetPos.mockClear()

      const p = usePlayer()
      p.currentBook.value = {
        id: 'guard-test',
        folder: '',
        category: '',
        author: '',
        title: 'Guard Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 300 }]
      p.currentTrackIndex.value = 0
      p.isLoading.value = true
      p.currentTime.value = 0

      // Simulate pause event calling savePosition internally —
      // trigger the save timer which calls savePosition
      mockAudio._emit('pause')

      // Position 0 during loading should NOT be saved to API
      expect(mockSetPos).not.toHaveBeenCalled()
    })

    it('saves position when not loading', async () => {
      const { api } = await import('../api')
      const mockSetPos = api.setPlaybackPosition as ReturnType<typeof vi.fn>
      mockSetPos.mockClear()

      // Simulate logged-in state so API save is not skipped
      authState.loggedIn = true

      const p = usePlayer()
      p.currentBook.value = {
        id: 'save-test',
        folder: '',
        category: '',
        author: '',
        title: 'Save Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 300 }]
      p.currentTrackIndex.value = 0
      p.isLoading.value = false
      p.currentTime.value = 120

      mockAudio._emit('pause')

      // Remote saves are throttled independently of the local timer.
      vi.advanceTimersByTime(5_100)

      // Position 120 with isLoading=false should be saved
      expect(mockSetPos.mock.calls[0]).toMatchObject([
        'save-test',
        { track_index: 0, position: 120, filename: 'a.mp3', updated: expect.any(String) },
        undefined,
      ])
      authState.loggedIn = false
    })
  })

  // ── startSeek / endSeek ─────────────────────────────────────────────────
  describe('startSeek / endSeek', () => {
    it('startSeek suppresses timeupdate, endSeek seeks and resumes updates', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.currentTime.value = 10

      // Start seeking — timeupdate should be suppressed
      p.startSeek()
      mockAudio.currentTime = 50
      mockAudio._emit('timeupdate')
      // currentTime should NOT have updated to 50 because isSeeking is true
      expect(p.currentTime.value).toBe(10)

      // End seeking — should seek to given position and resume updates
      p.endSeek(30)
      expect(p.currentTime.value).toBe(30)

      // After endSeek, timeupdate should work again
      mockAudio.currentTime = 40
      mockAudio._emit('timeupdate')
      expect(p.currentTime.value).toBe(40)
    })
  })

  // ── openFullscreen / closeFullscreen ──────────────────────────────────
  describe('openFullscreen / closeFullscreen', () => {
    it('openFullscreen sets isFullscreen to true', () => {
      const p = usePlayer()
      p.closeFullscreen() // ensure clean state
      expect(p.isFullscreen.value).toBe(false)
      p.openFullscreen()
      expect(p.isFullscreen.value).toBe(true)
    })

    it('closeFullscreen sets isFullscreen to false', () => {
      const p = usePlayer()
      p.openFullscreen()
      expect(p.isFullscreen.value).toBe(true)
      p.closeFullscreen()
      expect(p.isFullscreen.value).toBe(false)
    })
  })

  // ── setSleepTimer with -1 (end-of-track mode) ────────────────────────
  describe('setSleepTimer end-of-track', () => {
    it('setSleepTimer(-1) stops at the end of the chapter with the next one ready', () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 60 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 0
      p.currentBook.value = {
        id: 'sleep-test',
        folder: '',
        category: '',
        author: '',
        title: 'Sleep Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }

      p.setSleepTimer(-1)
      expect(p.sleepTimer.value).toBe(0)

      mockAudio.play.mockClear()
      mockAudio._emit('ended')
      expect(p.isPlaying.value).toBe(false)
      expect(mockAudio.play).not.toHaveBeenCalled()
      expect(p.currentTrackIndex.value).toBe(1)
      expect(p.sleepTimer.value).toBe(null)
    })

    it('sleepAtTrackEnd is cleared by setSleepTimer(null)', () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 60 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 0
      p.currentBook.value = {
        id: 'sleep-cancel',
        folder: '',
        category: '',
        author: '',
        title: 'Sleep Cancel',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }

      p.setSleepTimer(-1)
      expect(p.sleepTimer.value).toBe(0)

      // Cancel the sleep timer
      p.setSleepTimer(null)
      expect(p.sleepTimer.value).toBe(null)

      // Now ended should call nextTrack, not pause
      mockAudio._emit('ended')
      // nextTrack would try to playTrack(1) which is async
    })
  })

  // ── retryAudio ────────────────────────────────────────────────────────
  describe('retryAudio', () => {
    it('clears audioError and calls load + play', async () => {
      const p = usePlayer()
      p.currentBook.value = {
        id: 'retry-test',
        folder: '',
        category: '',
        author: '',
        title: 'Retry Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.audioError.value = true

      p.tracks.value = [{ index: 0, filename: '01.mp3', path: '', duration: 60 }]
      p.currentTime.value = 0
      mockAudio.load.mockClear()
      mockAudio.play.mockClear()

      p.retryAudio()

      expect(p.audioError.value).toBe(false)
      expect(p.isLoading.value).toBe(true)
      await vi.waitFor(() => expect(mockAudio.play).toHaveBeenCalled())
      expect(mockAudio.load).toHaveBeenCalled()
    })

    it('a chapter opened without a connection says so once and plays after a retry', async () => {
      const p = usePlayer()
      p.currentBook.value = {
        id: '7',
        folder: '',
        category: '',
        author: '',
        title: 'Кобзар',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.tracks.value = [
        { index: 0, filename: '01.mp3', path: '', duration: 60 },
        { index: 1, filename: '02.mp3', path: '', duration: 60 },
      ]
      outside.isOnline.value = false
      outside.sayError.mockClear()
      mockAudio.load.mockClear()
      p.playTrack(1)
      await vi.waitFor(() => expect(p.audioError.value).toBe(true))
      expect(p.isLoading.value).toBe(false)
      expect(mockAudio.load).not.toHaveBeenCalled()
      expect(outside.sayError).toHaveBeenCalledTimes(1)

      outside.isOnline.value = true
      p.retryAudio()
      await vi.waitFor(() => expect(mockAudio.load).toHaveBeenCalled())
      expect(p.currentTrackIndex.value).toBe(1)
      expect(p.audioError.value).toBe(false)
    })

    it('returns early when no book is loaded', () => {
      const p = usePlayer()
      p.currentBook.value = null
      p.audioError.value = true

      mockAudio.load.mockClear()
      mockAudio.play.mockClear()

      p.retryAudio()

      // audioError should remain true (early return, no action)
      expect(p.audioError.value).toBe(true)
      expect(mockAudio.load).not.toHaveBeenCalled()
      expect(mockAudio.play).not.toHaveBeenCalled()
    })
  })

  // ── skipErrorTrack ────────────────────────────────────────────────────
  describe('skipErrorTrack', () => {
    it('clears audioError and advances to next track', async () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 60 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 0
      p.currentBook.value = {
        id: 'skip-err',
        folder: '',
        category: '',
        author: '',
        title: 'Skip Error',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.audioError.value = true

      p.skipErrorTrack()
      await vi.advanceTimersByTimeAsync(0)

      expect(p.audioError.value).toBe(false)
      expect(p.currentTrackIndex.value).toBe(1)
    })
  })

  // ── prevTrack goes to previous when ≤3s ──────────────────────────────
  describe('prevTrack (go to previous track)', () => {
    it('goes to previous track when currentTime <= 3 and not on first track', async () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 60 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 1
      p.currentBook.value = {
        id: 'prev-test',
        folder: '',
        category: '',
        author: '',
        title: 'Prev Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.currentTime.value = 2 // <= 3 seconds
      mockAudio._setDuration(60)

      p.prevTrack()
      await vi.advanceTimersByTimeAsync(0)

      expect(p.currentTrackIndex.value).toBe(0)
    })

    it('does nothing when <=3s on first track', () => {
      const p = usePlayer()
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 60 }]
      p.currentTrackIndex.value = 0
      p.currentTime.value = 2
      mockAudio._setDuration(60)

      p.prevTrack()

      // Should stay on track 0 with same time (no seek, no prev)
      expect(p.currentTrackIndex.value).toBe(0)
    })
  })

  // ── skipBackward goes to prev track ───────────────────────────────────
  describe('skipBackward (prev track on underflow)', () => {
    it('goes to previous track when skip goes negative on non-first track', async () => {
      const p = usePlayer()
      p.tracks.value = [
        { index: 0, filename: 'a.mp3', path: '', duration: 60 },
        { index: 1, filename: 'b.mp3', path: '', duration: 60 },
      ]
      p.currentTrackIndex.value = 1
      p.currentBook.value = {
        id: 'skipback-test',
        folder: '',
        category: '',
        author: '',
        title: 'Skipback Test',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      p.currentTime.value = 5
      mockAudio._setDuration(60)
      p.isLoading.value = false

      // Skip back 30 seconds from 5s => newTime = -25 => should go to prev track
      p.skipBackward(30)
      await vi.advanceTimersByTimeAsync(0)

      expect(p.currentTrackIndex.value).toBe(0)
    })
  })

  // ── togglePlay ────────────────────────────────────────────────────────
  describe('togglePlay', () => {
    it('plays when paused', () => {
      const p = usePlayer()
      // Set a src so togglePlay doesn't early-return
      mockAudio.src = 'http://test/audio.mp3'
      mockAudio.pause() // ensure paused
      mockAudio.play.mockClear()

      p.togglePlay()

      expect(mockAudio.play).toHaveBeenCalled()
    })

    it('pauses when playing', () => {
      const p = usePlayer()
      mockAudio.src = 'http://test/audio.mp3'
      // Simulate playing state
      mockAudio.play()
      mockAudio.pause.mockClear()

      p.togglePlay()

      expect(mockAudio.pause).toHaveBeenCalled()
    })

    it('does nothing when no src', () => {
      const p = usePlayer()
      mockAudio.src = ''
      mockAudio.play.mockClear()
      mockAudio.pause.mockClear()

      p.togglePlay()

      expect(mockAudio.play).not.toHaveBeenCalled()
      expect(mockAudio.pause).not.toHaveBeenCalled()
    })
  })

  // ── Edge cases: NaN/Infinity guards ─────────────────────────────────────
  describe('NaN/Infinity guards', () => {
    it('seek ignores NaN', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.currentTime.value = 50
      p.seek(NaN)
      expect(p.currentTime.value).toBe(50)
    })

    it('seek ignores Infinity', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.currentTime.value = 50
      p.seek(Infinity)
      expect(p.currentTime.value).toBe(50)
    })

    it('setVolume ignores NaN', () => {
      const p = usePlayer()
      p.setVolume(0.5)
      p.setVolume(NaN)
      expect(p.volume.value).toBe(0.5)
    })

    it('setPlaybackRate ignores NaN', () => {
      const p = usePlayer()
      p.setPlaybackRate(1.5)
      p.setPlaybackRate(NaN)
      expect(p.playbackRate.value).toBe(1.5)
    })

    it('setPlaybackRate ignores 0', () => {
      const p = usePlayer()
      p.setPlaybackRate(1.5)
      p.setPlaybackRate(0)
      expect(p.playbackRate.value).toBe(1.5)
    })

    it('setPlaybackRate ignores negative', () => {
      const p = usePlayer()
      p.setPlaybackRate(1.5)
      p.setPlaybackRate(-1)
      expect(p.playbackRate.value).toBe(1.5)
    })

    it('setSleepTimer ignores NaN', () => {
      const p = usePlayer()
      p.setSleepTimer(NaN)
      expect(p.sleepTimer.value).toBe(null)
    })

    it('setSleepTimer ignores negative (except -1)', () => {
      const p = usePlayer()
      p.setSleepTimer(-5)
      expect(p.sleepTimer.value).toBe(null)
    })

    it('setSleepTimer rounds up fractional minutes', () => {
      const p = usePlayer()
      p.setSleepTimer(2.3)
      expect(p.sleepTimer.value).toBe(3)
    })

    it('formatTime returns 0:00 for negative', () => {
      const p = usePlayer()
      expect(p.formatTime(-1)).toBe('0:00')
      expect(p.formatTime(-100)).toBe('0:00')
    })

    it('nextTrack is safe with empty tracks', () => {
      const p = usePlayer()
      p.tracks.value = []
      p.currentTrackIndex.value = 0
      p.currentBook.value = {
        id: 'test',
        folder: '',
        category: '',
        author: '',
        title: 'T',
        reader: '',
        path: '',
        progress: 0,
        tags: [],
        note: '',
      }
      mockAudio.pause.mockClear()
      p.nextTrack()
      // 0 < -1 is false → pauses
      expect(mockAudio.pause).toHaveBeenCalled()
    })

    it('prevTrack is no-op on first track with <3s', () => {
      const p = usePlayer()
      p.tracks.value = [{ index: 0, filename: 'a.mp3', path: '', duration: 60 }]
      p.currentTrackIndex.value = 0
      p.currentTime.value = 1
      const prevIndex = p.currentTrackIndex.value
      p.prevTrack()
      expect(p.currentTrackIndex.value).toBe(prevIndex)
    })

    it('closePlayer is safe to call twice', () => {
      const p = usePlayer()
      p.closePlayer()
      p.closePlayer()
      expect(p.currentBook.value).toBe(null)
      expect(p.tracks.value).toEqual([])
    })

    it('endSeek with NaN is safe (seek ignores it)', () => {
      const p = usePlayer()
      mockAudio._setDuration(100)
      p.currentTime.value = 50
      p.endSeek(NaN)
      // seek(NaN) is ignored, isSeeking cleared
      expect(p.currentTime.value).toBe(50)
    })
  })

  // ── Resume after app restart (loadBook without autoplay) ────────────────
  describe('resume without autoplay', () => {
    const book = {
      id: '7',
      folder: '',
      category: '',
      author: 'Author',
      title: 'Title',
      reader: '',
      path: '',
      progress: 0,
      tags: [] as string[],
      note: '',
    }

    beforeEach(async () => {
      const { api } = await import('../api')
      vi.mocked(api.getBookTracks).mockResolvedValue({
        book_id: '7',
        count: 2,
        tracks: [
          { index: 0, filename: '01.mp3', path: '', duration: 600 },
          { index: 1, filename: '02.mp3', path: '', duration: 600 },
        ],
      })
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({
        track_index: 1,
        position: 42,
        updated: '2026-12-24T10:00:00Z',
      })
      authState.loggedIn = true
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
      mockAudio.currentTime = 0
    })
    afterEach(() => {
      authState.loggedIn = false
    })

    it('seeks to the saved position without starting playback', async () => {
      const p = usePlayer()
      await p.loadBook(book, undefined, false)
      mockAudio._emit('loadedmetadata')

      expect(p.currentTrackIndex.value).toBe(1)
      expect(mockAudio.currentTime).toBe(42)
      expect(p.currentTime.value).toBe(42)
      expect(mockAudio.play).not.toHaveBeenCalled()
    })

    it('leaving the app before pressing play keeps the saved position', async () => {
      const p = usePlayer()
      await p.loadBook(book, undefined, false)
      mockAudio._emit('loadedmetadata')
      window.dispatchEvent(new Event('beforeunload'))

      expect(JSON.parse(localStorage.getItem('leerio_pos_7') || '{}')).toMatchObject({ track_index: 1, position: 42 })
    })

    it('autoplay still seeks first, then plays', async () => {
      const p = usePlayer()
      await p.loadBook(book)
      expect(mockAudio.play).not.toHaveBeenCalled()
      mockAudio._emit('loadedmetadata')

      expect(mockAudio.currentTime).toBe(42)
      expect(mockAudio.play).toHaveBeenCalledTimes(1)
    })
  })
})

// ── Position across book and track switches ─────────────────────────────────
// A new book never gets the previous book's time, a new chapter never gets
// the old chapter's time — even if the app is closed in the very moment of the switch.
describe('position across switches', () => {
  const book = (id: string, title: string) => ({
    id,
    folder: '',
    category: '',
    author: '',
    title,
    reader: '',
    path: '',
    progress: 0,
    tags: [],
    note: '',
  })
  const threeTracks = [
    { index: 0, filename: '01.mp3', path: '', duration: 90 },
    { index: 1, filename: '02.mp3', path: '', duration: 90 },
    { index: 2, filename: '03.mp3', path: '', duration: 90 },
  ]
  /** The page is hidden / the app closes: the player saves where it is */
  const appCloses = () => window.dispatchEvent(new Event('beforeunload'))
  const saved = (id: string) => JSON.parse(localStorage.getItem(`leerio_pos_${id}`) || 'null')

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    usePlayer().closePlayer()
    mockAudio.currentTime = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("a new book never gets the previous book's time", async () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 1
    p.currentTime.value = 63.9
    p.isLoading.value = false
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: threeTracks } as never)
    vi.mocked(api.getPlaybackPosition).mockRejectedValue(new Error('offline'))

    const loading = p.loadBook(book('b', 'B'))
    appCloses()

    expect(saved('b')).toMatchObject({ track_index: 0, position: 0 })
    await loading
  })

  it("a new chapter never gets the old chapter's time", async () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 0
    p.currentTime.value = 40
    p.isLoading.value = false

    const switching = p.playTrack(2)
    appCloses()

    expect(saved('a')).toMatchObject({ track_index: 2, position: 0 })
    await switching
  })

  it('follows playback again once the audio is in the new chapter', async () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 0
    p.currentTime.value = 40
    p.isLoading.value = false

    await p.playTrack(2)
    mockAudio.currentTime = 7
    mockAudio._emit('playing')
    appCloses()

    expect(saved('a')).toMatchObject({ track_index: 2, position: 7 })
  })

  it('a chapter jump is saved as soon as the new chapter plays — no 5-second gap', async () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 0
    p.currentTime.value = 40
    p.isLoading.value = false

    await p.playTrack(2)
    mockAudio.currentTime = 0.4
    mockAudio._emit('playing')

    expect(saved('a')).toMatchObject({ track_index: 2, position: 0.4 })
  })

  it('saves authenticated position without reading HttpOnly cookies', async () => {
    const p = usePlayer()
    p.currentBook.value = book('auth-save', 'Authenticated')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 0
    p.currentTime.value = 12
    p.isLoading.value = false
    authState.loggedIn = true
    vi.mocked(api.setPlaybackPosition).mockClear()
    try {
      appCloses()
      await vi.advanceTimersByTimeAsync(5000)
      expect(vi.mocked(api.setPlaybackPosition).mock.calls[0]).toMatchObject([
        'auth-save',
        { track_index: 0, position: 12, filename: '01.mp3', updated: expect.any(String) },
        undefined,
      ])
    } finally {
      authState.loggedIn = false
    }
  })

  describe('a book in a folder of the device', () => {
    const FOLDER = 'fs:Кобзар'
    const files = threeTracks.map((t) => ({ ...t, path: `Audiobooks/Кобзар/${t.filename}` }))
    const shelf = {
      id: FOLDER,
      title: 'Кобзар',
      author: '',
      folderPath: 'Audiobooks/Кобзар',
      tracks: files,
      sizeBytes: 3,
      synced: false,
      addedAt: '',
    }
    const there = { track_index: 2, position: 33, updated: '2026-12-20T10:00:00Z' }

    beforeEach(() => {
      usePlayer().closePlayer()
      localStorage.removeItem(`leerio_pos_${FOLDER}`)
      useFileScanner().fsBooks.value = { [FOLDER]: shelf }
      localStorage.setItem('leerio_fs_books', JSON.stringify({ [FOLDER]: shelf }))
      authState.loggedIn = true
      vi.mocked(api.setPlaybackPosition).mockClear()
      vi.mocked(api.getPlaybackPosition).mockReset().mockResolvedValue(there)
    })
    afterEach(() => {
      authState.loggedIn = false
      vi.mocked(api.getPlaybackPosition).mockReset().mockResolvedValue({ track_index: 0, position: 0 })
    })

    it('its place goes to the account', async () => {
      const p = usePlayer()
      p.currentBook.value = book(FOLDER, 'Кобзар')
      p.tracks.value = files
      p.currentTrackIndex.value = 1
      p.currentTime.value = 12
      p.isLoading.value = false
      appCloses()
      await vi.advanceTimersByTimeAsync(5000)
      expect(vi.mocked(api.setPlaybackPosition).mock.calls).toMatchObject([
        [FOLDER, { track_index: 1, position: 12, filename: files[1]!.filename, by: expect.any(String) }, undefined],
      ])
    })

    const sentLast = () => vi.mocked(api.setPlaybackPosition).mock.calls.slice(-1)[0]![1]
    /** The server keeps its own place, or takes the one that is sent */
    const answers = (place?: object) =>
      vi
        .mocked(api.setPlaybackPosition)
        .mockImplementation(
          async (_id, sent) => ({ ...sent, updated: '2026-12-26T10:00:00Z', former: null, ...place }) as never,
        )
    afterEach(
      () =>
        void vi
          .mocked(api.setPlaybackPosition)
          .mockReset()
          .mockResolvedValue(undefined as never),
    )
    const listen = async (seconds: number) => {
      const p = usePlayer()
      p.isPlaying.value = true
      mockAudio._emit('play')
      for (let i = 0; i < seconds; i++) {
        mockAudio.currentTime++
        mockAudio._emit('timeupdate')
        await vi.advanceTimersByTimeAsync(1000)
      }
    }

    it('after the app was installed again, the place comes with the first sync', async () => {
      await meetPlace(FOLDER)
      expect(saved(FOLDER)).toMatchObject({ track_index: 2, position: 33, seen: there.updated })
      expect(api.setPlaybackPosition).not.toHaveBeenCalled()
      vi.mocked(api.getPlaybackPosition).mockClear()
      await meetPlace(FOLDER)
      expect(resumePosition(FOLDER)?.trackIndex).toBe(2)
    })

    it('opened before the sign-in and not played, it goes to where another device stopped', async () => {
      authState.loggedIn = false
      const p = usePlayer()
      const old = {
        track_index: 0,
        position: 5,
        updated: '2026-12-19T10:00:00Z',
        seen: 'x',
        sent: '2026-12-19T10:00:00Z',
      }
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify(old))
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      authState.loggedIn = true
      await meetPlace(FOLDER)
      expect(p.currentTrackIndex.value).toBe(2)
      appCloses()
      expect(saved(FOLDER)).toMatchObject({ track_index: 2, position: 33 })
      p.closePlayer()
    })

    it('while it plays, the place of another device is only offered, and the seconds listened are told', async () => {
      authState.loggedIn = false
      const p = usePlayer()
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      authState.loggedIn = true
      answers({ ...there, filename: files[2]!.filename, by: 'another' })
      outside.offer.mockClear()
      await listen(12)
      expect(p.currentTrackIndex.value).toBe(0)
      expect(sentLast()).toMatchObject({ track_index: 0, by: expect.any(String) })
      expect(sentLast().heard).toBeGreaterThan(5)
      expect(sentLast().heard).toBeLessThan(13)
      expect(outside.offer).toHaveBeenCalledTimes(1)
      outside.offer.mock.calls[0]![2].run()
      expect(p.currentTrackIndex.value).toBe(2)
      p.closePlayer()
    })

    it('the place that gave way is one tap away, and so is the one it is left for', async () => {
      const p = usePlayer()
      const former = { track_index: 2, position: 40, updated: there.updated }
      const place = { track_index: 0, position: 50, updated: '2026-12-26T09:00:00Z', heard: 50, by: 'me' }
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify(place))
      answers({ former })
      await meetPlace(FOLDER)
      expect(formerPosition(FOLDER)).toMatchObject({ trackIndex: 2, seekPos: 40 })
      await p.returnToFormer(book(FOLDER, 'Кобзар'))
      mockAudio._emit('loadedmetadata')
      appCloses()
      expect(p.currentTrackIndex.value).toBe(2)
      expect(formerPosition(FOLDER)).toMatchObject({ trackIndex: 0, seekPos: 50 })
      p.closePlayer()
    })

    it('listened to before the sign-in, it stays, and the place of the account is offered', async () => {
      authState.loggedIn = false
      const p = usePlayer()
      await p.loadBook(book(FOLDER, 'Кобзар'), 0, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      await listen(40)
      authState.loggedIn = true
      answers({ former: { ...there, filename: files[2]!.filename } })
      outside.offer.mockClear()
      await meetPlace(FOLDER)
      expect(sentLast().heard).toBeGreaterThan(30)
      expect(p.currentTrackIndex.value).toBe(0)
      expect(outside.offer).toHaveBeenCalledTimes(1)
      outside.offer.mock.calls[0]![2].run()
      expect(p.currentTrackIndex.value).toBe(2)
      expect(saved(FOLDER).former).toMatchObject({ track_index: 0 })
      p.closePlayer()
    })

    const missing = async (index: number) => {
      const far = { track_index: index, position: 900, filename: '08.mp3', updated: there.updated, by: 'another' }
      vi.mocked(api.getPlaybackPosition).mockResolvedValue(far)
      answers(far)
      outside.offer.mockClear()
      mockAudio.play.mockClear()
      await usePlayer().loadBook(book(FOLDER, 'Кобзар'))
      return far
    }

    it.each([1, 7])('the chapter %i is not here: no other one plays by itself, and the place waits', async (index) => {
      const p = usePlayer()
      const { updated, track_index, position, filename } = await missing(index)
      expect(p.audioError.value).toBe(true)
      expect(p.chapterMissing.value).toBeTruthy()
      expect([p.currentTrack.value, p.currentTrackIndex.value]).toEqual([null, -1])
      // Nothing of the chapter before is left to sound from the lock screen or the headset
      expect(mockAudio.src).toBe('')
      p.seek(20)
      p.skipForward()
      p.skipBackward()
      p.nextTrack()
      p.prevTrack()
      p.endSeek(300)
      expect([p.currentTime.value, p.chapterMissing.value !== '']).toEqual([0, true])
      expect(outside.offer).not.toHaveBeenCalled()
      expect(resumePosition(FOLDER)).toBeNull()
      p.togglePlay()
      await vi.advanceTimersByTimeAsync(6000)
      appCloses()
      p.closePlayer()
      await vi.advanceTimersByTimeAsync(6000)
      expect(mockAudio.play).not.toHaveBeenCalled()
      expect(api.setPlaybackPosition).not.toHaveBeenCalled()
      expect(saved(FOLDER)).toMatchObject({ track_index, position, filename, seen: updated })
    })

    it('the screen is locked while a book opens whose chapter is not here: the place waits', async () => {
      const p = usePlayer()
      const far = { track_index: 7, position: 900, filename: '08.mp3', updated: there.updated, by: 'another' }
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify(far))
      p.currentTime.value = 55
      const opening = p.loadBook(book(FOLDER, 'Кобзар'))
      appCloses()
      expect(saved(FOLDER)).toMatchObject(far)
      await vi.advanceTimersByTimeAsync(2000)
      await opening
      p.closePlayer()
      expect(saved(FOLDER)).toMatchObject(far)
    })

    it('another device has gone on to a chapter that is not here, and the screen is locked while it opens', async () => {
      const p = usePlayer()
      const far = { track_index: 7, position: 900, filename: '08.mp3', updated: there.updated, by: 'another' }
      localStorage.setItem(
        `leerio_pos_${FOLDER}`,
        JSON.stringify({ track_index: 1, position: 20, filename: '02.mp3', updated: '2026-12-01T10:00:00Z', by: 'me' }),
      )
      answers(far)
      p.currentTime.value = 55
      const opening = p.loadBook(book(FOLDER, 'Кобзар'))
      for (let i = 0; i < 100; i++) {
        appCloses()
        await Promise.resolve()
      }
      await opening
      expect(saved(FOLDER)).toMatchObject({ track_index: 7, position: 900, filename: '08.mp3' })
      p.closePlayer()
      expect(saved(FOLDER)).toMatchObject({ track_index: 7, position: 900, filename: '08.mp3' })
    })

    it('another device goes on in a chapter that is here: the book is ready there, and the player stays small', async () => {
      const p = usePlayer()
      await missing(7)
      p.closeFullscreen()
      p.togglePlay()
      await vi.advanceTimersByTimeAsync(2000)
      expect([p.chapterMissing.value !== '', p.isFullscreen.value]).toEqual([true, false])
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({ ...there, updated: '2026-12-27T10:00:00Z' })
      await meetPlace(FOLDER)
      await vi.advanceTimersByTimeAsync(2000)
      expect([p.chapterMissing.value, p.currentTrackIndex.value, p.isFullscreen.value]).toEqual(['', 2, false])
      expect(mockAudio.play).not.toHaveBeenCalled()
      p.closePlayer()
    })

    it('the way back from a chapter that is not here: the message goes, and its place is kept', async () => {
      const p = usePlayer()
      const former = { track_index: 1, position: 20, filename: '02.mp3', updated: '2026-12-01T10:00:00Z' }
      const far = { track_index: 7, position: 900, filename: '08.mp3', updated: there.updated, by: 'me', former }
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify({ ...far, seen: there.updated, sent: there.updated }))
      await p.loadBook(book(FOLDER, 'Кобзар'))
      expect(p.chapterMissing.value).toBeTruthy()
      await p.returnToFormer(book(FOLDER, 'Кобзар'))
      await vi.advanceTimersByTimeAsync(2000)
      expect([p.chapterMissing.value, p.currentTrackIndex.value]).toEqual(['', 1])
      expect(saved(FOLDER)).toMatchObject({ track_index: 1, former: { track_index: 7, position: 900 } })
      p.closePlayer()
    })

    it('the chapter is not here: what the listener chooses plays, and the place of the account stays beside', async () => {
      const p = usePlayer()
      await missing(7)
      p.skipErrorTrack()
      await vi.advanceTimersByTimeAsync(0)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      expect([p.chapterMissing.value, p.currentTrackIndex.value]).toEqual(['', 0])
      await listen(6)
      expect(sentLast()).toMatchObject({ track_index: 0, former: { track_index: 7, position: 900 } })
      expect(sentLast().seen).toBeUndefined()
      p.closePlayer()
    })

    it('another file at the start of the folder: the chapter is found by its file', async () => {
      const p = usePlayer()
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({ ...there, track_index: 0, filename: files[1]!.filename })
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      expect([p.currentTrackIndex.value, p.currentTime.value]).toEqual([1, 33])
    })

    const renamed = (names: string[], own = files.map(({ filename }) => filename)) =>
      files.map((t, i) => ({ ...t, filename: names[i]!, path: `Audiobooks/Кобзар/${own[i]}` }))
    const shelve = (tracks: typeof files) => void (useFileScanner().fsBooks.value = { [FOLDER]: { ...shelf, tracks } })

    it('a chapter renamed in the app: the place stays in it, and is kept under the name of the file', async () => {
      shelve(renamed(['a.mp3', 'b.mp3', 'Дорога.mp3']))
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify({ ...there, filename: files[2]!.filename }))
      expect(resumePosition(FOLDER)?.trackIndex).toBe(2)
      authState.loggedIn = false
      const p = usePlayer()
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      mockAudio.currentTime = 33
      await listen(5)
      expect(saved(FOLDER).position).toBeGreaterThan(35)
      expect(saved(FOLDER)).toMatchObject({ track_index: 2, filename: files[2]!.filename })
      expect(saved(FOLDER).former).toBeUndefined()
      p.closePlayer()
    })

    it('the files were renamed: it goes on by the number, and the place itself is not lost', async () => {
      const name = files[2]!.filename
      shelve(renamed(['x1.mp3', 'x2.mp3', 'x3.mp3'], ['x1.mp3', 'x2.mp3', 'x3.mp3']))
      const p = usePlayer()
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({ ...there, filename: name })
      answers()
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      expect([p.currentTrackIndex.value, p.currentTime.value]).toEqual([2, 33])
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      mockAudio.currentTime = 33
      await listen(12)
      const first = vi.mocked(api.setPlaybackPosition).mock.calls[0]![1]
      expect(formerPosition(FOLDER)).toBeNull()
      expect(first).toMatchObject({ track_index: 2, former: { track_index: 2, position: 33, filename: name } })
      p.closePlayer()
    })

    it('the place moves while the book waits in the player: the way back is on screen at once', async () => {
      authState.loggedIn = false
      const p = usePlayer()
      const old = { track_index: 0, position: 5, updated: '2026-12-19T10:00:00Z' }
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify({ ...old, sent: old.updated, seen: 'x' }))
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      const label = computed(() => formerPosition(FOLDER)?.trackIndex)
      expect(label.value).toBeUndefined()
      authState.loggedIn = true
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({ ...there, former: old })
      await meetPlace(FOLDER)
      expect(label.value).toBe(0)
      p.closePlayer()
    })

    it('a chapter chosen by hand is no book opened for a moment', async () => {
      authState.loggedIn = false
      const p = usePlayer()
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      p.nextTrack()
      await vi.advanceTimersByTimeAsync(0)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      await listen(10)
      authState.loggedIn = true
      answers()
      await meetPlace(FOLDER)
      expect(sentLast()).toMatchObject({ track_index: 1 })
      expect(sentLast().heard).toBeGreaterThanOrEqual(30)
      p.closePlayer()
    })

    it('the way back works without a connection', async () => {
      authState.loggedIn = false
      const p = usePlayer()
      const place = { track_index: 0, position: 50, updated: '2026-12-26T09:00:00Z', former: { ...there } }
      localStorage.setItem(`leerio_pos_${FOLDER}`, JSON.stringify(place))
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      mockAudio._emit('loadedmetadata')
      p.isLoading.value = false
      await p.returnToFormer(book(FOLDER, 'Кобзар'))
      expect(formerPosition(FOLDER)).toMatchObject({ trackIndex: 0, seekPos: 50 })
      expect(saved(FOLDER)).toMatchObject({ track_index: 2, position: 33 })
      p.closePlayer()
    })

    it('a clock that is ahead changes nothing', async () => {
      vi.mocked(api.getPlaybackPosition).mockResolvedValue({
        ...there,
        now: new Date(Date.now() - 3 * 3600_000).toISOString(),
      })
      await meetPlace(FOLDER)
      expect(Date.parse(saved(FOLDER).updated)).toBe(Date.parse(there.updated) + 3 * 3600_000)
    })

    it('it opens where another device stopped', async () => {
      const p = usePlayer()
      await p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      expect([p.currentTrackIndex.value, p.currentTime.value]).toEqual([2, 33])
    })

    it('a slow connection does not hold it', async () => {
      vi.mocked(api.getPlaybackPosition).mockImplementation(
        (_id, signal) => new Promise((_, no) => signal!.addEventListener('abort', () => no(new Error('aborted')))),
      )
      const p = usePlayer()
      const opened = p.loadBook(book(FOLDER, 'Кобзар'), 1, false)
      await opened
      expect(p.currentTrackIndex.value).toBe(1)
      const again = p.loadBook(book(FOLDER, 'Кобзар'), undefined, false)
      await vi.advanceTimersByTimeAsync(1500)
      await again
      expect(p.tracks.value).toHaveLength(3)
    })

    it('forgotten: the place that is on its way comes first', async () => {
      const order: string[] = []
      vi.mocked(api.setPlaybackPosition).mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 100))
        order.push('saved')
        return there
      })
      vi.mocked(api.forgetPlaybackPosition).mockImplementationOnce(async () => {
        order.push('forgotten')
        return { ok: true }
      })
      const p = usePlayer()
      p.currentBook.value = book(FOLDER, 'Кобзар')
      p.tracks.value = files
      p.currentTime.value = 12
      p.isLoading.value = false
      p.closePlayer()
      const done = forgetPlaceElsewhere(FOLDER)
      await vi.advanceTimersByTimeAsync(100)
      await done
      expect(order).toEqual(['saved', 'forgotten'])
    })
  })

  it('prefers a newer local position over an older online position', async () => {
    localStorage.setItem(
      'leerio_pos_newer',
      JSON.stringify({ track_index: 2, position: 17, updated: '2026-11-28T12:00:00.000Z' }),
    )
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: threeTracks } as never)
    vi.mocked(api.getPlaybackPosition).mockResolvedValue({
      track_index: 0,
      position: 3,
      updated: '2026-11-27 12:00:00',
    })
    const player = usePlayer()
    await player.loadBook(book('newer', 'Newer'), undefined, false)
    mockAudio._emit('loadedmetadata')
    expect(player.currentTrackIndex.value).toBe(2)
    expect(player.currentTime.value).toBe(17)
  })

  it('a chapter jump is saved as soon as the new chapter plays — no 5-second gap', async () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 0
    p.currentTime.value = 40
    p.isLoading.value = false

    await p.playTrack(2)
    mockAudio.currentTime = 0.4
    mockAudio._emit('playing')

    expect(saved('a')).toMatchObject({ track_index: 2, position: 0.4 })
  })

  it('chapters put in another order while a book plays: the same file goes on, its place under the new number', () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 2
    p.currentTime.value = 40
    p.isLoading.value = false
    mockAudio.src = 'http://test/playing.mp3'
    mockAudio.pause.mockClear()

    p.reorderTracks('other', [2, 0, 1])
    expect(p.tracks.value).toEqual(threeTracks)

    p.reorderTracks('a', [2, 0, 1])
    expect(p.currentTrackIndex.value).toBe(0)
    expect(p.tracks.value.map((t) => [t.index, t.filename])).toEqual([
      [0, threeTracks[2]!.filename],
      [1, threeTracks[0]!.filename],
      [2, threeTracks[1]!.filename],
    ])
    expect(mockAudio.src).toBe('http://test/playing.mp3')
    expect(mockAudio.pause).not.toHaveBeenCalled()
    expect(saved('a')).toMatchObject({ track_index: 0, position: 40 })
  })

  it('a chapter removed, one renamed and one added while a book plays: the same file goes on', () => {
    const p = usePlayer()
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 2
    p.currentTime.value = 40
    p.isLoading.value = false
    const next = [
      threeTracks[1]!,
      { ...threeTracks[2]!, filename: 'Епілог.mp3' },
      { ...threeTracks[0]!, filename: 'new.mp3' },
    ]
    p.reorderTracks('a', [1, 2, -1], next)
    expect(p.currentTrackIndex.value).toBe(1)
    expect(p.tracks.value.map((t) => [t.index, t.filename])).toEqual([
      [0, threeTracks[1]!.filename],
      [1, 'Епілог.mp3'],
      [2, 'new.mp3'],
    ])
    expect(saved('a')).toMatchObject({ track_index: 1, position: 40 })
  })

  it('labels follow the book in the player; other books show where they were left', () => {
    const p = usePlayer()
    localStorage.setItem('leerio_pos_b', JSON.stringify({ track_index: 1, position: 12 }))
    p.currentBook.value = book('a', 'A')
    p.tracks.value = threeTracks
    p.currentTrackIndex.value = 0
    const label = computed(() => resumePosition('a')?.trackIndex)

    expect(label.value).toBe(0)
    p.currentTrackIndex.value = 2
    expect(label.value).toBe(2)
    expect(resumePosition('b')).toEqual({ trackIndex: 1, seekPos: 12 })
  })

  it('a label follows a newer place from the server, never an older one', async () => {
    const time = '2026-12-24T10:00:00Z'
    const kept = { track_index: 1, position: 12, updated: time, seen: time, sent: time, by: 'me' }
    localStorage.setItem('leerio_pos_b', JSON.stringify(kept))
    vi.mocked(api.setPlaybackPosition).mockImplementationOnce(async (_id, place) => ({ ...place, updated: time }))
    const label = computed(() => resumePosition('b')?.trackIndex)
    const answer = (track_index: number, updated: string) =>
      vi.mocked(api.getPlaybackPosition).mockResolvedValueOnce({ track_index, position: 5, updated })
    answer(0, '2026-12-24T09:00:00+00:00')
    await takeRemotePosition('b')
    expect(label.value).toBe(1)
    answer(2, '2026-12-24T11:00:00+00:00')
    await takeRemotePosition('b')
    expect(label.value).toBe(2)
  })

  it('a book never opened stays so: the empty answer of the server is no place', async () => {
    vi.mocked(api.getPlaybackPosition).mockResolvedValueOnce({
      track_index: 0,
      position: 0,
      filename: '',
      updated: null,
    })
    await takeRemotePosition('never')
    expect(resumePosition('never')).toBeNull()
  })
})

describe('the end of a chapter and of the book', () => {
  const book = (id: string) => ({
    id,
    folder: '',
    category: '',
    author: '',
    title: id,
    reader: '',
    path: '',
    progress: 0,
    tags: [],
    note: '',
  })
  const chapters = (durations: number[]) =>
    durations.map((duration, index) => ({ index, filename: `0${index + 1}.mp3`, path: '', duration }))
  const saved = (id: string) => JSON.parse(localStorage.getItem(`leerio_pos_${id}`) || 'null')

  /** The book plays its chapter `index`, `time` seconds in */
  async function playing(id: string, index: number, time: number) {
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: chapters([90, 90, 90]) } as never)
    vi.mocked(api.getPlaybackPosition).mockRejectedValue(new Error('no place yet'))
    const p = usePlayer()
    await p.loadBook(book(id), index)
    chapterLoads()
    mockAudio.currentTime = time
    mockAudio._emit('playing')
    mockAudio._emit('play')
    return p
  }
  function chapterLoads(duration = 90) {
    mockAudio.currentTime = 0
    mockAudio._setDuration(duration)
    mockAudio._emit('loadedmetadata')
  }
  /** The browser pauses the element, then reports the end */
  async function chapterEnds() {
    mockAudio.currentTime = mockAudio.duration
    mockAudio._emit('timeupdate')
    mockAudio.pause()
    mockAudio._emit('pause')
    mockAudio._emit('ended')
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    authState.loggedIn = false
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    usePlayer().closePlayer()
    localStorage.clear()
    store.statuses = {}
    store.progress = {}
    mockAudio.currentTime = 0
    mockAudio._setDuration(0)
    mockAudio.play.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it('a chapter leads to the next one, playing', async () => {
    const p = await playing('1', 0, 80)
    mockAudio.play.mockClear()
    await chapterEnds()
    expect(p.currentTrackIndex.value).toBe(1)
    expect(mockAudio.play).toHaveBeenCalledTimes(1)
    expect(store.statuses).toEqual({ '1': 'reading' })
  })

  it('"end of chapter" on the timer: Play starts the next chapter, also after a restart', async () => {
    const p = await playing('1', 0, 80)
    p.setSleepTimer(-1)
    mockAudio.play.mockClear()
    await chapterEnds()
    expect(mockAudio.play).not.toHaveBeenCalled()
    expect(saved('1')).toMatchObject({ track_index: 1, position: 0 })

    chapterLoads()
    p.togglePlay()
    expect(p.currentTrackIndex.value).toBe(1)
    expect(mockAudio.currentTime).toBe(0)
    expect(mockAudio.play).toHaveBeenCalledTimes(1)
  })

  it('a place chosen in the waiting chapter is not lost', async () => {
    const p = await playing('1', 0, 80)
    p.setSleepTimer(-1)
    await chapterEnds()
    chapterLoads()
    p.seek(33)
    window.dispatchEvent(new Event('beforeunload'))
    expect(saved('1')).toMatchObject({ track_index: 1, position: 33 })
  })

  it('a place chosen before the first Play is not lost', async () => {
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: chapters([90, 90]) } as never)
    vi.mocked(api.getPlaybackPosition).mockRejectedValue(new Error('no place yet'))
    const p = usePlayer()
    await p.loadBook(book('1'), undefined, false)
    chapterLoads()
    p.seek(33)
    window.dispatchEvent(new Event('beforeunload'))
    expect(saved('1')).toMatchObject({ track_index: 0, position: 33 })
  })

  it('"end of chapter" in the last chapter finishes the book', async () => {
    const p = await playing('1', 2, 80)
    p.setSleepTimer(-1)
    await chapterEnds()
    expect(p.bookFinished.value).toBe(true)
    expect(p.sleepTimer.value).toBe(null)
  })

  it('a book listened to the end is done, and stays so', async () => {
    authState.loggedIn = true
    const p = await playing('1', 2, 80)
    await chapterEnds()
    expect(p.isPlaying.value).toBe(false)
    expect(store.statuses).toEqual({ '1': 'done' })
    expect(store.progress['1']).toBe(100)
    expect(resumePosition('1')?.finished).toBe(true)
    p.closePlayer()
    expect(resumePosition('1')).toEqual({ trackIndex: 2, seekPos: 90, finished: true })
    expect(syncRecords).toHaveBeenCalledWith(['progress'])
  })

  it('a guest and a device book: done as well', async () => {
    await playing('1', 2, 80)
    await chapterEnds()
    authState.loggedIn = true
    localBook.value = { tracks: chapters([90, 90]) }
    await playing('lb:x', 1, 80)
    await chapterEnds()
    expect(store.statuses).toEqual({ '1': 'done', 'lb:x': 'done' })
  })

  it('Play on a finished book starts it over: in the player and after a restart', async () => {
    const p = await playing('1', 2, 80)
    await chapterEnds()
    p.togglePlay()
    await vi.advanceTimersByTimeAsync(0)
    expect(p.currentTrackIndex.value).toBe(0)
    expect(p.bookFinished.value).toBe(false)
    expect([store.statuses['1'], store.progress['1']]).toEqual(['reading', 0])

    await p.playTrack(2)
    chapterLoads()
    mockAudio._emit('playing')
    await chapterEnds()
    p.closePlayer()
    await p.loadBook(book('1'), undefined, false)
    expect([p.currentTrackIndex.value, p.bookFinished.value]).toEqual([2, true])
    expect(store.statuses['1']).toBe('done')
    chapterLoads()
    expect(mockAudio.currentTime).toBe(90)
    p.closePlayer()

    mockAudio.play.mockClear()
    await p.loadBook(book('1'))
    expect([p.currentTrackIndex.value, p.bookFinished.value]).toEqual([0, false])
    expect(mockAudio.play).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.statuses['1']).toBe('reading')
  })

  it('a chapter of a finished book heard again does not take the mark off, "start over" does', async () => {
    const p = await playing('1', 2, 80)
    await chapterEnds()
    p.jumpTo(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.statuses['1']).toBe('done')
    p.startOver()
    await vi.advanceTimersByTimeAsync(0)
    expect([p.currentTrackIndex.value, store.statuses['1']]).toEqual([0, 'reading'])
  })

  it.each([
    ['in the player', (p: ReturnType<typeof usePlayer>) => p.jumpTo(0)],
    ['of a closed book', (p: ReturnType<typeof usePlayer>) => (p.closePlayer(), p.loadBook(book('1'), 0))],
  ])('the first chapter of a finished book chosen %s starts it over', async (_name, choose) => {
    const p = await playing('1', 2, 80)
    await chapterEnds()
    await choose(p)
    await vi.advanceTimersByTimeAsync(0)
    expect([store.statuses['1'], store.progress['1']]).toEqual(['reading', 0])
  })

  it.each([
    ['a chosen chapter', (p: ReturnType<typeof usePlayer>) => p.jumpTo(1)],
    ['Play', (p: ReturnType<typeof usePlayer>) => p.togglePlay()],
  ])('%s: a book put aside is being listened to again', async (_name, begin) => {
    const p = await playing('1', 0, 10)
    p.togglePlay()
    mockAudio._emit('pause')
    store.statuses['1'] = 'paused'
    begin(p)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.statuses['1']).toBe('reading')
  })

  it.each([
    ['in the player', async () => usePlayer().togglePlay()],
    ['opened again', async () => (usePlayer().closePlayer(), usePlayer().loadBook(book('fs:a')))],
  ])('a finished book that got a new chapter goes on and is not finished any more: %s', async (_name, goOn) => {
    const shelve = (n: number) => {
      const tracks = chapters([90, 90, 90].slice(0, n)).map((track) => ({ ...track, path: `a/${track.filename}` }))
      const meta = { id: 'fs:a', title: 'a', author: '', folderPath: 'Audiobooks/a', tracks, sizeBytes: 0, addedAt: '' }
      useFileScanner().fsBooks.value = { 'fs:a': meta }
    }
    shelve(2)
    const p = await playing('fs:a', 1, 80)
    await chapterEnds()
    expect(store.statuses['fs:a']).toBe('done')
    shelve(3)
    await goOn()
    await vi.advanceTimersByTimeAsync(0)
    expect([p.currentTrackIndex.value > 0, p.bookFinished.value]).toEqual([true, false])
    expect(store.statuses['fs:a']).toBe('reading')
  })

  it('a finished book without its mark starts over from nothing as well', async () => {
    const p = await playing('1', 2, 80)
    await chapterEnds()
    delete store.statuses['1']
    p.togglePlay()
    await vi.advanceTimersByTimeAsync(0)
    expect([store.statuses['1'], store.progress['1']]).toEqual(['reading', 0])
  })

  it('the speed of a book goes back to the one of all books', async () => {
    saveBookRate(undefined, 1.25)
    const p = await playing('1', 0, 10)
    expect([p.playbackRate.value, p.hasOwnRate.value]).toEqual([1.25, false])
    p.setPlaybackRate(2)
    expect([p.playbackRate.value, p.hasOwnRate.value]).toEqual([2, true])
    p.resetPlaybackRate()
    expect([p.playbackRate.value, p.hasOwnRate.value, mockAudio.playbackRate]).toEqual([1.25, false, 1.25])
    saveBookRate(undefined, 1.5)
    expect(bookRate('1')).toBe(1.5)
  })

  it('going back in a finished book makes it unfinished', async () => {
    const p = await playing('1', 2, 80)
    await chapterEnds()
    p.seek(30)
    expect(p.bookFinished.value).toBe(false)
    expect(saved('1')).toMatchObject({ track_index: 2, position: 30 })
    expect(saved('1').finished).toBeUndefined()
  })

  it('a place saved at the end of a chapter opens at the next one', async () => {
    localStorage.setItem('leerio_pos_1', JSON.stringify({ track_index: 0, position: 90 }))
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: chapters([90, 90]) } as never)
    vi.mocked(api.getPlaybackPosition).mockRejectedValue(new Error('offline'))
    const p = usePlayer()
    await p.loadBook(book('1'))
    chapterLoads()
    await vi.advanceTimersByTimeAsync(0)
    expect(p.currentTrackIndex.value).toBe(1)
  })

  it('a chapter chosen while the book is loading does not get the saved time', async () => {
    localStorage.setItem('leerio_pos_1', JSON.stringify({ track_index: 0, position: 40 }))
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: chapters([90, 90]) } as never)
    vi.mocked(api.getPlaybackPosition).mockRejectedValue(new Error('offline'))
    const p = usePlayer()
    await p.loadBook(book('1'))
    await p.playTrack(1)
    chapterLoads()
    expect(mockAudio.currentTime).toBe(0)
  })

  it('a bookmark at the very end of a chapter plays that end, not the chapter anew', async () => {
    const p = await playing('1', 0, 10)
    await p.playTrack(1, 90)
    chapterLoads()
    expect(mockAudio.currentTime).toBe(89.5)
  })

  it('skipping past the end of the last chapter finishes the book', async () => {
    const p = await playing('1', 2, 80)
    p.skipForward(30)
    expect(p.bookFinished.value).toBe(true)
    expect(saved('1')).toMatchObject({ track_index: 2, position: 90, finished: true })
  })

  describe('a skip over the edge of a chapter', () => {
    const place = (p: ReturnType<typeof usePlayer>) => [p.currentTrackIndex.value, mockAudio.currentTime]
    async function skipped(skip: () => void, duration = 90) {
      mockAudio.play.mockClear()
      skip()
      await vi.advanceTimersByTimeAsync(0)
      chapterLoads(duration)
    }

    it('back leads to the end of the previous chapter, playing', async () => {
      const p = await playing('1', 1, 5)
      await skipped(() => p.skipBackward(15))
      expect(place(p)).toEqual([0, 80])
      expect(mockAudio.play).toHaveBeenCalledTimes(1)
    })

    it('forward carries the rest into the next chapter', async () => {
      const p = await playing('1', 0, 80)
      await skipped(() => p.skipForward(30))
      expect(place(p)).toEqual([1, 20])
      expect(mockAudio.play).toHaveBeenCalledTimes(1)
    })

    it('a paused player stays paused and keeps the new place', async () => {
      const p = await playing('1', 1, 5)
      p.togglePlay()
      mockAudio._emit('pause')
      await skipped(() => p.skipBackward(15))
      expect(place(p)).toEqual([0, 80])
      expect(saved('1')).toMatchObject({ track_index: 0, position: 80 })
      await skipped(() => p.skipForward(30))
      expect(place(p)).toEqual([1, 20])
      expect([mockAudio.play.mock.calls.length, p.isPlaying.value]).toEqual([0, false])
      p.togglePlay()
      expect(mockAudio.play).toHaveBeenCalledTimes(1)
    })

    it('passes a chapter shorter than the skip', async () => {
      localBook.value = { tracks: chapters([90, 5, 90]) }
      const p = await playing('lb:x', 2, 2)
      await skipped(() => p.skipBackward(15))
      expect(place(p)).toEqual([0, 82])
    })

    it('counts from the end of a chapter whose length was not known, and saves nothing until it is', async () => {
      localBook.value = { tracks: chapters([0, 0]) }
      const p = await playing('lb:x', 1, 5)
      await skipped(() => {
        p.skipBackward(15)
        window.dispatchEvent(new Event('beforeunload'))
        expect(saved('lb:x')).toMatchObject({ track_index: 1, position: 5 })
      }, 60)
      expect(place(p)).toEqual([0, 50])
      mockAudio._emit('playing')
      expect(saved('lb:x')).toMatchObject({ track_index: 0, position: 50 })
    })
  })

  it('the length of the book is shown only when every chapter has one', async () => {
    localBook.value = { tracks: chapters([0, 0]) }
    const p = await playing('lb:x', 0, 2)
    expect(p.lengthKnown.value).toBe(false)
    expect(p.shownTime.value).toEqual({ elapsed: 2, total: 90, percent: (2 / 90) * 100 })
    expect(p.overallProgress.value).toBe(0)

    await p.playTrack(1)
    chapterLoads(60)
    mockAudio.currentTime = 15
    mockAudio._emit('playing')
    expect(p.shownTime.value).toEqual({ elapsed: 105, total: 150, percent: 70 })
  })

  describe('the chosen speed', () => {
    const chosen = () => [mockAudio.playbackRate, usePlayer().playbackRate.value]

    it('is the speed of the first chapter', async () => {
      localStorage.setItem('leerio_playback_rate', '1.5')
      await playing('1', 0, 0)
      expect(chosen()).toEqual([1.5, 1.5])
    })

    it('stays in the next chapter', async () => {
      const p = await playing('1', 0, 20)
      p.setPlaybackRate(1.5)
      mockAudio.load.mockClear()
      p.nextTrack()
      await vi.waitFor(() => expect(mockAudio.load).toHaveBeenCalled())
      expect(chosen()).toEqual([1.5, 1.5])
    })

    it('stays after Retry', async () => {
      const p = await playing('1', 0, 20)
      p.setPlaybackRate(2)
      mockAudio._emit('error')
      mockAudio.load.mockClear()
      p.retryAudio()
      await vi.waitFor(() => expect(mockAudio.load).toHaveBeenCalled())
      expect(chosen()).toEqual([2, 2])
    })

    it('belongs to its book', async () => {
      const p = await playing('1', 0, 0)
      p.setPlaybackRate(2)
      await playing('2', 0, 0)
      expect(chosen()).toEqual([1, 1])
      await playing('1', 0, 0)
      expect(chosen()).toEqual([2, 2])
    })
  })

  it("a chapter that is still loading shows its own time, not the old chapter's", async () => {
    vi.mocked(api.getBookTracks).mockResolvedValue({ tracks: chapters([90, 40]) } as never)
    const p = usePlayer()
    await p.loadBook(book('1'), 0)
    chapterLoads()
    mockAudio._emit('playing')
    p.seek(70)
    p.nextTrack()
    mockAudio._emit('timeupdate')
    expect([p.currentTime.value, p.duration.value]).toEqual([0, 40])
  })

  describe('a chapter that does not load', () => {
    /** Both the audio and the refused play() report the same failure */
    async function fails() {
      const p = await playing('1', 0, 20)
      outside.sayError.mockClear()
      p.closeFullscreen()
      mockAudio.play.mockImplementationOnce(async () => {
        mockAudio.error = { code: 4 }
        mockAudio._emit('error')
        throw new DOMException('', 'NotSupportedError')
      })
      return p
    }
    afterEach(() => {
      mockAudio.error = null
      outside.isOnline.value = true
    })

    it('is named once', async () => {
      const p = await fails()
      p.nextTrack()
      await vi.waitFor(() => expect(outside.sayError).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(0)
      expect(outside.sayError).toHaveBeenCalledTimes(1)
    })

    it('is named by the open player alone', async () => {
      const p = await fails()
      p.openFullscreen()
      p.nextTrack()
      await vi.waitFor(() => expect(p.audioError.value).toBe(true))
      await vi.advanceTimersByTimeAsync(0)
      expect(outside.sayError).not.toHaveBeenCalled()
    })

    it('without a connection says so', async () => {
      const p = await fails()
      outside.isOnline.value = false
      p.nextTrack()
      await vi.waitFor(() => expect(p.audioError.value).toBe(true))
      expect(p.playbackErrorText.value).toBe(i18n.global.t('player.unavailableOffline'))
    })
  })

  it('a file that fails shows Play, and Play tries again', async () => {
    const p = await playing('1', 1, 20)
    expect(p.isPlaying.value).toBe(true)
    mockAudio._emit('error')
    expect([p.isPlaying.value, p.audioError.value]).toEqual([false, true])
    mockAudio.load.mockClear()
    p.togglePlay()
    await vi.waitFor(() => expect(mockAudio.load).toHaveBeenCalledTimes(1))
  })

  it('+5 minutes prolong the running timer without restarting its minute', async () => {
    const p = await playing('1', 0, 0)
    p.setSleepTimer(5)
    await vi.advanceTimersByTimeAsync(90_000)
    p.extendSleepTimer(5)
    expect(p.sleepTimer.value).toBe(9)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(p.sleepTimer.value).toBe(8)
  })

  describe('lock screen', () => {
    const metadata = vi.fn()
    beforeEach(() => {
      metadata.mockClear()
      Object.defineProperty(navigator, 'mediaSession', {
        value: {
          set metadata(value: unknown) {
            metadata(value)
          },
          setActionHandler: vi.fn(),
          setPositionState: vi.fn(),
        },
        configurable: true,
      })
    })

    it('shows the chapter as the player names it', async () => {
      await import('../i18n')
      await playing('1', 1, 0)
      expect(metadata.mock.lastCall![0]).toMatchObject({ title: 'Chapter 2', album: '1' })
    })

    it('shows the cover kept on the device, made small', async () => {
      const shrink = vi.spyOn(await import('../utils/bookCover'), 'shrinkCover')
      shrink.mockResolvedValue('data:image/jpeg;base64,small')
      localBook.value = { tracks: chapters([90]), coverDataUrl: 'data:image/png;base64,big' }
      await playing('lb:x', 0, 0)
      expect(shrink).toHaveBeenCalledWith('data:image/png;base64,big')
      expect(metadata.mock.lastCall![0].artwork).toEqual([
        { src: 'data:image/jpeg;base64,small', type: 'image/jpeg', sizes: '512x512' },
      ])
    })
  })
})
