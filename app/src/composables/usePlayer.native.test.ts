import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { bookRate, saveBookRate } from '../utils/listeningPreferences'
import type { NativePlaybackState } from '../utils/nativePlayback'

const engine = vi.hoisted(() => ({
  state: vi.fn(),
  saved: vi.fn(),
  forget: vi.fn(async () => {}),
  command: vi.fn(async () => {}),
  loadBook: vi.fn(async () => {}),
  publish: vi.fn(async (_options: { books: Record<string, unknown> }) => {}),
  configure: vi.fn(async () => {}),
  addListener: vi.fn(async (_event: string, listener: (state: unknown) => void) => {
    engine.tell = listener
    return { remove: async () => {} }
  }),
  tell: (_state: unknown) => {},
}))
vi.mock('../utils/nativePlayback', async (original) => ({
  ...(await original<object>()),
  nativeAvailable: () => true,
  nativeEnabled: () => true,
  nativePlayback: engine,
}))
vi.mock('idb-keyval', async () => await import('../test/idbMemory'))
vi.mock('../utils/audioEdition', () => ({ validatedEdition: async () => null }))

const id = 'fs:Кобзар'
const path = (n: number) => `Audiobooks/Кобзар/0${n}.mp3`
localStorage.setItem(
  'leerio_fs_books',
  JSON.stringify({
    [id]: {
      id,
      title: 'Кобзар',
      author: '',
      folderPath: 'Audiobooks/Кобзар',
      tracks: [1, 2].map((n) => ({ index: n - 1, filename: `0${n}.mp3`, path: path(n), duration: 90 })),
      sizeBytes: 0,
      synced: false,
      addedAt: '',
    },
  }),
)

const { forgetPlaceElsewhere, savedPosition, settleNativePlace, takeNativePlaces, usePlayer } =
  await import('./usePlayer')
const { useLocalData } = await import('./useLocalData')
const { useToast } = await import('./useToast')
await import('../i18n')

const state = (changes: Partial<NativePlaybackState>): NativePlaybackState => ({
  bookId: id,
  trackIndex: 1,
  trackCount: 2,
  seconds: 0,
  duration: 90,
  playing: true,
  requestedPlay: true,
  loading: false,
  error: false,
  speed: 1,
  sleep: null,
  ...changes,
})
const atTheEnd = state({ seconds: 90, playing: false, requestedPlay: false })
const book = {
  id,
  title: 'Кобзар',
  author: '',
  folder: '',
  category: '',
  reader: '',
  path: '',
  progress: 0,
  tags: [],
  note: '',
}

describe('the phone engine', () => {
  const p = usePlayer()
  beforeEach(async () => {
    p.closePlayer()
    await flushPromises()
    localStorage.removeItem(`leerio_pos_${id}`)
    engine.saved.mockResolvedValue({})
    engine.state.mockResolvedValue(state({}))
    vi.clearAllMocks()
  })

  it('a book played to the end is finished; Play starts it over', async () => {
    await p.loadBook(book, 1)
    engine.tell(atTheEnd)
    engine.tell(atTheEnd)
    await flushPromises()
    expect(p.bookFinished.value).toBe(true)
    expect(savedPosition(id)).toEqual({ trackIndex: 1, seekPos: 90, finished: true })
    expect(await useLocalData().getRecord('statuses', id)).toBe('done')

    p.togglePlay()
    await flushPromises()
    expect(engine.command.mock.calls).toEqual([
      [{ action: 'seek', value: 0, track: 0 }],
      [{ action: 'play', value: undefined, track: undefined }],
    ])
    engine.tell(state({ trackIndex: 0 }))
    expect(p.bookFinished.value).toBe(false)
  })

  it('a book started in the car can be put back to the speed of all books', async () => {
    saveBookRate(id, 2)
    engine.tell(state({ speed: 2 }))
    expect([p.playbackRate.value, p.hasOwnRate.value]).toEqual([2, true])
    p.resetPlaybackRate()
    await flushPromises()
    expect(engine.command).toHaveBeenLastCalledWith({ action: 'speed', value: 1, track: undefined })
    expect([p.playbackRate.value, p.hasOwnRate.value, bookRate(id)]).toEqual([1, false, 1])
  })

  it('a book that ended while the app was closed starts over', async () => {
    engine.saved.mockResolvedValue({ track: 1, ms: 90_000, updated: Date.now() })
    await p.loadBook(book)
    expect(engine.loadBook).toHaveBeenCalledWith(expect.objectContaining({ trackIndex: 0, seconds: 0, play: true }))
  })

  it('what was listened to in the car is taken before the places are synced, an older one is not', async () => {
    const updated = Date.now()
    engine.saved.mockResolvedValue({ track: 0, ms: 30_000, updated })
    await takeNativePlaces()
    expect(savedPosition(id)).toEqual({ trackIndex: 0, seekPos: 30, finished: undefined })
    engine.saved.mockResolvedValue({ track: 1, ms: 5_000, updated: updated - 1000 })
    await takeNativePlaces()
    expect(savedPosition(id)?.trackIndex).toBe(0)
    engine.saved.mockResolvedValue({ track: 1, ms: 90_000, updated: updated + 1000 })
    await takeNativePlaces()
    expect(savedPosition(id)).toEqual({ trackIndex: 1, seekPos: 90, finished: true })
  })

  it('a moment in the car is told from listening', async () => {
    const heard = () => JSON.parse(localStorage.getItem(`leerio_pos_${id}`)!).heard
    const time = new Date(Date.now() - 60_000).toISOString()
    const place = { track_index: 0, position: 20, updated: time, sent: time, seen: time }
    localStorage.setItem(`leerio_pos_${id}`, JSON.stringify(place))
    engine.saved.mockResolvedValue({ track: 0, ms: 25_000, updated: Date.now() })
    await takeNativePlaces()
    expect(heard()).toBe(5)
    engine.saved.mockResolvedValue({ track: 1, ms: 5_000, updated: Date.now() + 1000 })
    await takeNativePlaces()
    expect(heard()).toBeUndefined()
  })

  it('the next person does not get the places the engine kept, nor does a deleted book', async () => {
    const { claimAccountData } = await import('./useAccountData')
    await claimAccountData('anna')
    expect(engine.forget).not.toHaveBeenCalled()
    await claimAccountData('')
    expect(engine.forget.mock.calls).toEqual([[{ bookId: undefined }]])
    await forgetPlaceElsewhere(id)
    expect(engine.forget).toHaveBeenLastCalledWith({ bookId: id })
  })

  it('stopped by the timer at the end of a chapter, the book is not finished', async () => {
    await p.loadBook(book, 0)
    engine.tell({ ...atTheEnd, trackIndex: 0 })
    expect(p.bookFinished.value).toBe(false)
    p.togglePlay()
    await flushPromises()
    expect(engine.command.mock.calls).toEqual([[{ action: 'play', value: undefined, track: undefined }]])
  })

  const command = (action: string, value?: number, track?: number) => [{ action, value, track }]
  /** The engine plays, or waits, at this place; only the commands after it count */
  async function at(changes: Partial<NativePlaybackState>) {
    await p.loadBook(book, 1)
    engine.tell(state(changes))
    engine.command.mockClear()
  }

  it.each([
    ['back', 1, 5, () => p.skipBackward(15), command('seek', 80, 0)],
    ['forward', 0, 80, () => p.skipForward(30), command('seek', 20, 1)],
  ])('a skip %s over the edge of a chapter lands beyond it and does not press Play', async (...row) => {
    const [, trackIndex, seconds, skip, expected] = row
    await at({ trackIndex, seconds, playing: false, requestedPlay: false })
    skip()
    await flushPromises()
    expect(engine.command.mock.calls).toEqual([expected])
  })

  it('back into a chapter of unknown length stops at the start of this one', async () => {
    await at({ seconds: 2 })
    p.tracks.value[0]!.duration = 0
    p.skipBackward(15)
    await flushPromises()
    expect(engine.command.mock.calls).toEqual([command('seek', 0)])
  })

  it('going back in a finished book does not start it', async () => {
    await at({ seconds: 90, playing: false, requestedPlay: false })
    p.skipBackward(15)
    await flushPromises()
    expect(engine.command.mock.calls).toEqual([command('pause'), command('seek', 75)])
  })

  describe('a way back after a jump', () => {
    const { toasts } = useToast()
    beforeEach(() => (toasts.value = []))

    it.each([
      ['along the seek bar', () => p.endSeek(80)],
      ['to another chapter', () => p.jumpTo(0)],
      ['to a bookmark', () => p.jumpTo(0, 30)],
    ])('%s', async (_, jump) => {
      await at({ seconds: 5 })
      jump()
      engine.tell(state({ trackIndex: 0, seconds: 40 }))
      await flushPromises()
      expect(toasts.value.map((toast) => toast.message)).toEqual(['Chapter 2 · 0:05'])
      engine.command.mockClear()
      toasts.value[0]!.action!.run()
      await flushPromises()
      expect(engine.command.mock.calls).toEqual([command('seek', 5, 1)])
    })

    it('is not offered for a near place', async () => {
      await at({ seconds: 5 })
      p.endSeek(60)
      p.jumpTo(1, 30)
      expect(toasts.value).toEqual([])
    })

    it('leads to the last place left', async () => {
      await at({ seconds: 5 })
      p.endSeek(80)
      p.endSeek(1)
      expect(toasts.value.map((toast) => toast.message)).toEqual(['Chapter 2 · 1:20'])
    })
  })

  it('the chapters got other numbers: the engine is given the new list, at the same place', async () => {
    const { useFileScanner } = await import('./useFileScanner')
    const scanner = useFileScanner()
    const before = scanner.getFsBook(id)!
    await p.loadBook(book, 1)
    engine.tell(state({ trackIndex: 1, seconds: 40 }))
    p.closeFullscreen()
    const first = { index: 0, filename: '00.mp3', path: path(0), duration: 90 }
    const tracks = [first, ...before.tracks.map((track, i) => ({ ...track, index: i + 1 }))]
    scanner.saveFsBook({ ...before, tracks })
    p.reorderTracks(id, [-1, 0, 1], tracks)
    // Of the former list, on its way while the new one is set
    engine.tell(state({ trackIndex: 1, seconds: 41 }))
    engine.state.mockResolvedValue(state({ trackIndex: 2, trackCount: 3, seconds: 40 }))
    await flushPromises()
    expect(engine.loadBook).toHaveBeenLastCalledWith(
      expect.objectContaining({ trackIndex: 2, seconds: 40, play: true }),
    )
    expect([p.currentTrackIndex.value, savedPosition(id)?.trackIndex, p.isFullscreen.value]).toEqual([2, 2, false])
    p.closePlayer()
    scanner.saveFsBook(before)
  })

  it('what the engine kept is taken by the former numbers, and only once', async () => {
    const { useFileScanner } = await import('./useFileScanner')
    engine.saved.mockResolvedValue({ track: 1, ms: 30_000, updated: Date.now() })
    await settleNativePlace(id, useFileScanner().getFsBook(id)!.tracks)
    expect(savedPosition(id)).toMatchObject({ trackIndex: 1, seekPos: 30 })
    expect(engine.forget).toHaveBeenCalledWith({ bookId: id })
  })

  it('the chapter is not here, and the car starts the book: the player follows the car', async () => {
    const missing = { track_index: 7, position: 40, filename: '08.mp3', updated: new Date().toISOString() }
    localStorage.setItem(`leerio_pos_${id}`, JSON.stringify(missing))
    await p.loadBook(book)
    expect(p.chapterMissing.value).toBe('Chapter 8')
    engine.tell(state({ playing: false, requestedPlay: false }))
    expect(p.chapterMissing.value).toBe('Chapter 8')
    engine.tell(state({ trackIndex: 1, seconds: 5 }))
    expect([p.chapterMissing.value, p.currentTrack.value?.filename]).toEqual(['', '02.mp3'])
  })

  it('the car starts a book whose chapter is not here: its place is kept beside', async () => {
    const missing = {
      track_index: 7,
      position: 40,
      filename: '08.mp3',
      updated: new Date().toISOString(),
      by: 'another',
    }
    const beside = () => JSON.parse(localStorage.getItem(`leerio_pos_${id}`)!)
    for (const isOpen of [true, false]) {
      p.closePlayer()
      await flushPromises()
      localStorage.setItem(`leerio_pos_${id}`, JSON.stringify(missing))
      if (isOpen) await p.loadBook(book)
      engine.tell(state({ trackIndex: 0, seconds: 0, loading: true }))
      expect(beside()).toMatchObject({ track_index: 7, position: 40 })
      engine.tell(state({ trackIndex: 1, seconds: 5 }))
      expect(beside()).toMatchObject({ track_index: 1, position: 5, former: { track_index: 7, position: 40 } })
    }
  })

  const keep = (place: object) =>
    localStorage.setItem(`leerio_pos_${id}`, JSON.stringify({ updated: new Date().toISOString(), ...place }))
  const FAR = { track_index: 7, position: 40, filename: '08.mp3', by: 'another' }

  it('Play pressed while the book of the last time opens is heard', async () => {
    keep({ track_index: 1, position: 40, filename: '02.mp3' })
    const opening = p.loadBook(book, undefined, false)
    p.togglePlay()
    await opening
    expect(engine.loadBook).toHaveBeenCalledWith(expect.objectContaining({ trackIndex: 1, seconds: 40, play: true }))
  })

  it('the screen is locked while a book opens where the car stopped: the place of the car stays', async () => {
    keep({ track_index: 0, position: 10, filename: '01.mp3', updated: '2026-12-20T10:00:00Z' })
    engine.saved.mockResolvedValue({ track: 1, ms: 40_000, updated: Date.now() })
    let isLocked = false
    engine.configure.mockImplementationOnce(async () => {
      isLocked = window.dispatchEvent(new Event('beforeunload'))
      expect(savedPosition(id)).toMatchObject({ trackIndex: 1, seekPos: 40 })
    })
    await p.loadBook(book)
    expect([isLocked, p.audioError.value]).toEqual([true, false])
  })

  it('the engine does not open the book: the sleep timer still counts', async () => {
    p.setSleepTimer(1)
    engine.loadBook.mockRejectedValueOnce(new Error('dead'))
    vi.useFakeTimers()
    try {
      await p.loadBook(book, 0)
      expect([p.audioError.value, p.sleepTimer.value]).toEqual([true, 1])
      await vi.advanceTimersByTimeAsync(61_000)
      expect(p.sleepTimer.value).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the place is not here and the engine does not answer: the chosen chapter can be tried again', async () => {
    keep(FAR)
    engine.configure.mockRejectedValueOnce(new Error('dead'))
    await p.loadBook(book, 1)
    expect([p.audioError.value, p.currentTrack.value?.filename]).toEqual([true, '02.mp3'])
  })

  it('a book whose chapter is not here was played to its end in the car: its place is kept beside', async () => {
    keep(FAR)
    engine.tell(atTheEnd)
    const place = JSON.parse(localStorage.getItem(`leerio_pos_${id}`)!)
    expect(place).toMatchObject({ track_index: 1, finished: true, former: { track_index: 7, position: 40 } })
  })

  it('the mark of a finished book is taken off: the next start of the app does not put it back', async () => {
    const { useBookStatus } = await import('./useBookStatus')
    const status = () => useLocalData().getRecord('statuses', id)
    engine.tell(atTheEnd)
    await flushPromises()
    expect(await status()).toBe('done')
    p.closePlayer()
    await useBookStatus().saveStatus(id, undefined)
    engine.tell(atTheEnd)
    await flushPromises()
    expect(p.bookFinished.value).toBe(true)
    expect(await status()).not.toBe('done')
  })

  it('a book heard to its end in the car while the app was closed is finished', async () => {
    const { useBookStatus } = await import('./useBookStatus')
    await useBookStatus().saveStatus(id, 'reading')
    engine.saved.mockResolvedValue({ track: 1, ms: 90_000, updated: Date.now() })
    await takeNativePlaces()
    engine.tell(atTheEnd)
    await flushPromises()
    expect(await useLocalData().getRecord('statuses', id)).toBe('done')
  })

  it('the car is told that the chapter of a book is not here', async () => {
    const updated = new Date().toISOString()
    const place = { track_index: 7, position: 40, filename: '08.mp3', updated }
    localStorage.setItem(`leerio_pos_${id}`, JSON.stringify(place))
    await p.syncNativeLibrary()
    expect(engine.publish.mock.lastCall![0].books[id]).toMatchObject({ missing: Date.parse(updated) })
    localStorage.setItem(`leerio_pos_${id}`, JSON.stringify({ ...place, filename: '02.mp3' }))
    await p.syncNativeLibrary()
    expect(engine.publish.mock.lastCall![0].books[id]).toMatchObject({ missing: undefined, position: { track: 1 } })
  })

  it('the sleep timer goes on in the next book', async () => {
    await p.loadBook(book, 1)
    engine.tell(state({ sleep: 12 }))
    vi.clearAllMocks()
    await p.loadBook(book, 0)
    await flushPromises()
    expect(engine.command.mock.calls.slice(-1)).toEqual([[{ action: 'sleep', value: 12, track: undefined }]])
  })

  it('gets the chapter names the player shows', async () => {
    await p.syncNativeLibrary()
    expect(engine.publish.mock.lastCall![0].books[id]).toMatchObject({
      tracks: [
        { filename: '01.mp3', title: 'Chapter 1' },
        { filename: '02.mp3', title: 'Chapter 2' },
      ],
    })
  })
})
