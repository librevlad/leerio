import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import type { Bookmark } from '../types'

const currentBook = ref<{ id: string } | null>(null)
const currentTrackIndex = ref(0)
const tracks = ref([{ filename: '01.mp3' }, { filename: '02.mp3' }])
const currentTime = ref(10)
const playbackRate = ref(1)
const isLoading = ref(false)
const chapterMissing = ref('')
const version = ref(0)
const rows = new Map<string, Bookmark[]>()
const mark = (id: number, note: string): Bookmark => ({ id, track: 0, time: 10, note, ts: '' })
const read = vi.fn(async (id: string) => [...(rows.get(id) ?? [])])
const add = vi.fn(async (entry: { bookId: string; track: number; time: number; note: string; ts: string }) => {
  rows.set(entry.bookId, [
    ...(rows.get(entry.bookId) ?? []),
    { ...mark(2, entry.note), track: entry.track, time: entry.time },
  ])
})
const success = vi.fn()
vi.mock('./useLocalData', () => ({ hasOwnFiles: () => true, useLocalData: () => ({ getBookmarks: read }) }))
vi.mock('./useRecords', () => ({ useRecords: () => ({ version, addBookmark: add }) }))
vi.mock('./usePlayer', () => ({
  usePlayer: () => ({ currentBook, chapterMissing, tracks, currentTrackIndex, currentTime, playbackRate, isLoading }),
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('./useToast', () => ({ useToast: () => ({ success, error: vi.fn() }) }))
const { useBookmarkHere } = await import('./useBookmarkHere')
const { useBookmarks } = await import('./useBookmarks')
let scope = effectScope()

beforeEach(() => {
  scope = effectScope()
  rows.clear()
  rows.set('fs:synthetic-a', [mark(1, 'A')])
  rows.set('fs:synthetic-b', [])
  read.mockReset().mockImplementation(async (id: string) => [...(rows.get(id) ?? [])])
  add.mockClear()
  success.mockClear()
  currentBook.value = { id: 'fs:synthetic-a' }
})
afterEach(() => scope.stop())

describe('bookmark scope when the player changes books', () => {
  it('hides the previous book immediately, while the next bookmarks load', async () => {
    const player = scope.run(useBookmarkHere)!
    await player.load()
    expect(player.bookmarks.value.map((m) => m.note)).toEqual(['A'])
    currentBook.value = { id: 'fs:synthetic-b' }
    expect(player.bookmarks.value).toEqual([])
  })

  it('the same playback position in a new book is a new mark, not a false success', async () => {
    const player = scope.run(useBookmarkHere)!
    await player.load()
    currentBook.value = { id: 'fs:synthetic-b' }
    await player.addHere()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ bookId: 'fs:synthetic-b', track: 0, time: 10 }))
    expect(success).toHaveBeenCalledOnce()
    expect(rows.get('fs:synthetic-a')).toEqual([mark(1, 'A')])
    expect(rows.get('fs:synthetic-b')).toHaveLength(1)
  })

  it('does not duplicate a new book mark while its list is still on the way', async () => {
    const player = scope.run(useBookmarkHere)!
    await player.load()
    rows.set('fs:synthetic-b', [mark(3, 'B')])
    currentBook.value = { id: 'fs:synthetic-b' }
    await player.addHere()
    expect(add).not.toHaveBeenCalled()
    expect(rows.get('fs:synthetic-b')).toEqual([mark(3, 'B')])
  })

  it('saves into the book that was open at the press when the listener switched during the read', async () => {
    const player = scope.run(useBookmarkHere)!
    await player.load()
    let finish!: (rows: Bookmark[]) => void
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    currentBook.value = { id: 'fs:synthetic-b' }
    const marking = player.addHere()
    currentBook.value = { id: 'fs:synthetic-c' }
    finish([])
    await marking
    expect(add).toHaveBeenCalledOnce()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ bookId: 'fs:synthetic-b' }))
    expect(player.justMarked.value).toBe(false)
  })

  it('a mark has the name of its file, and is known by it under any number', async () => {
    const player = scope.run(useBookmarkHere)!
    rows.set('fs:synthetic-a', [{ ...mark(1, 'of another device'), track: 1, filename: '01.mp3' }])
    await player.load()
    await player.addHere()
    expect(add).not.toHaveBeenCalled()
    currentTrackIndex.value = 1
    await player.addHere()
    currentTrackIndex.value = 0
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ track: 1, filename: '02.mp3' }))
  })

  it('no mark while the chapter is not here', async () => {
    const player = scope.run(useBookmarkHere)!
    rows.set('fs:synthetic-a', [])
    await player.load()
    chapterMissing.value = 'Дорога'
    await player.addHere()
    chapterMissing.value = ''
    expect(add).not.toHaveBeenCalled()
  })
  it('keeps another book mark in flight when the earlier write completes', async () => {
    rows.set('fs:synthetic-a', [])
    const player = scope.run(useBookmarkHere)!
    await player.load()
    let finishA!: () => void
    let finishB!: () => void
    const delayed =
      (wait: Promise<void>) =>
      async (entry: { bookId: string; track: number; time: number; note: string; ts: string }) => {
        await wait
        rows.set(entry.bookId, [
          ...(rows.get(entry.bookId) ?? []),
          { ...mark(2, entry.note), track: entry.track, time: entry.time },
        ])
      }
    add.mockImplementationOnce(
      delayed(
        new Promise((resolve) => {
          finishA = resolve
        }),
      ),
    )
    add.mockImplementationOnce(
      delayed(
        new Promise((resolve) => {
          finishB = resolve
        }),
      ),
    )
    const first = player.addHere()
    currentBook.value = { id: 'fs:synthetic-b' }
    const second = player.addHere()
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2))
    finishA()
    await first
    const oldIndicator = player.justMarked.value
    await player.addHere()
    finishB()
    await second
    expect(add).toHaveBeenCalledTimes(2)
    expect(rows.get('fs:synthetic-b')).toHaveLength(1)
    expect(oldIndicator).toBe(false)
  })
  it('a slower read of the same book cannot overwrite a newer refresh', async () => {
    const bookId = ref<string | undefined>('fs:synthetic-a')
    const list = scope.run(() => useBookmarks(bookId))!
    await list.load()
    let finish!: (value: Bookmark[]) => void
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const old = list.load()
    rows.set('fs:synthetic-a', [mark(9, 'New')])
    await list.load()
    finish([mark(1, 'Old')])
    await old
    expect(list.bookmarks.value.map((m) => m.note)).toEqual(['New'])
  })
})
