import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'
import { Filesystem } from '@capacitor/filesystem'
import i18n from '../i18n'
import { useFileScanner } from './useFileScanner'
import { useFolderChanges } from './useFolderChanges'
import { useLocalData } from './useLocalData'
import { marksIn } from '../utils/places'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({ request: async () => ({ granted: true, blocked: false }) }),
}))
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: { readdir: vi.fn(), stat: vi.fn(), requestPermissions: async () => ({ publicStorage: 'granted' }) },
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE' },
}))
const player = vi.hoisted(() => ({
  currentBook: { value: null as unknown },
  currentTrackIndex: { value: 0 },
  chapterMissing: { value: '' },
  closePlayer: vi.fn(),
  reorderTracks: vi.fn(),
}))
const settleNativePlace = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./usePlayer', () => ({ usePlayer: () => player, settleNativePlace }))
vi.mock('./useRecords', () => ({ recordsChanged: vi.fn(), useRecords: () => ({ version: ref(0) }) }))

const ID = 'fs:Кобзар'
const FOLDER = 'Audiobooks/Кобзар'
const local = useLocalData()
const scanner = useFileScanner()
let apply: () => ReturnType<ReturnType<typeof useFolderChanges>['applyFolderChanges']>
let follow: (id: string) => Promise<void>
let take: (id: string) => Promise<void>

/** `unreadable`: a folder inside that gives no answer */
function folder(files: string[], unreadable = false, sizes: Record<string, number> = {}) {
  const there = new Set(files.map((name) => `${FOLDER}/${name}`))
  const entries = (names: string[], type = 'file') => names.map((name) => ({ name, type, size: sizes[name] ?? 10 }))
  vi.mocked(Filesystem.readdir).mockImplementation((async ({ path }: { path: string }) => {
    if (path === 'Audiobooks') return { files: entries(['Кобзар'], 'directory') }
    if (path === FOLDER) return { files: [...entries(files), ...(unreadable ? entries(['CD2'], 'directory') : [])] }
    throw new Error('EACCES')
  }) as never)
  vi.mocked(Filesystem.stat).mockImplementation((async ({ path }: { path: string }) => {
    if (!there.has(path)) throw new Error('ENOENT')
    return {}
  }) as never)
}

async function rescan(files: string[], unreadable = false) {
  folder(files, unreadable)
  expect(await scanner.scan()).toEqual([])
  return (await apply()).map((book) => book.title)
}
const names = () => scanner.getFsBook(ID)!.tracks.map((track) => track.filename)
/** The numbers of the chapters here, and the notes */
const marks = async () => {
  const chapterOf = marksIn(scanner.getFsBook(ID)!.tracks)
  return (await local.getBookmarks(ID)).map((mark) => [chapterOf(mark), mark.note])
}
/** The notes, and the files the bookmarks open */
async function opened() {
  const { tracks } = scanner.getFsBook(ID)!
  const chapterOf = marksIn(tracks)
  return (await local.getBookmarks(ID)).map((mark) => [mark.note, tracks[chapterOf(mark) ?? -1]?.filename])
}
const place = () => JSON.parse(localStorage.getItem(`leerio_pos_${ID}`)!)

beforeEach(async () => {
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
  vi.stubGlobal('confirm', () => true)
  localStorage.clear()
  delete scanner.fsBooks.value[ID]
  player.currentBook.value = null
  player.currentTrackIndex.value = 0
  player.chapterMissing.value = ''
  folder(['1.mp3', '2.mp3', '3.mp3'])
  scanner.addFsBooks(await scanner.scan())
  for (const mark of await local.storedMarks()) await local.dropMark(mark)
  for (const track of [1, 2]) {
    await local.saveMark({ id: track, bookId: ID, track, time: 5, note: `в ${track + 1}.mp3`, ts: '' })
  }
  localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify({ track_index: 2, position: 40, filename: '3.mp3' }))
  mount(
    {
      setup: () => (
        ({ applyFolderChanges: apply, followFolder: follow, takeNewFiles: take } = useFolderChanges()),
        () => null
      ),
    },
    { global: { plugins: [i18n] } },
  )
})

describe('the folder of a book has changed', () => {
  it('nothing changed: nothing is updated', async () => {
    expect(await rescan(['1.mp3', '2.mp3', '3.mp3'])).toEqual([])
  })

  it('a file in the middle: the place and the bookmarks stay with their chapters', async () => {
    player.currentBook.value = { id: ID }
    expect(await rescan(['1.mp3', '1a.mp3', '2.mp3', '3.mp3'])).toEqual(['Кобзар'])
    expect(names()).toEqual(['1.mp3', '1a.mp3', '2.mp3', '3.mp3'])
    expect(await marks()).toEqual([
      [2, 'в 2.mp3'],
      [3, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 3, position: 40 })
    expect(player.reorderTracks).toHaveBeenCalledWith(ID, [0, -1, 1, 2], expect.any(Array))
    expect(await rescan(['1.mp3', '1a.mp3', '2.mp3', '3.mp3'])).toEqual([])
  })

  it('renamed files are the same chapters, and a name given by the listener stays', async () => {
    const tracks = scanner.getFsBook(ID)!.tracks
    scanner.editFsBook(ID, 'Кобзар', '', {
      chapters: tracks.map((t, i) => ({ ...t, filename: i ? t.filename : 'Пролог' })) as never,
    })
    await rescan(['Глава 1.mp3', 'Глава 2.mp3', 'Глава 3.mp3'])
    expect(names()).toEqual(['Пролог', 'Глава 2.mp3', 'Глава 3.mp3'])
    expect(await marks()).toEqual([
      [1, 'в 2.mp3'],
      [2, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 2, position: 40 })
  })

  it('a chapter with a bookmark is gone: the bookmark waits for its file, and nobody is asked', async () => {
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    await local.saveMark({ id: 1, bookId: ID, track: 1, time: 5, note: 'в 2.mp3', ts: '', uid: 'u', seen: 'rev' })
    expect(await rescan(['1.mp3', '3.mp3'])).toEqual(['Кобзар'])
    expect(await opened()).toEqual([
      ['в 2.mp3', undefined],
      ['в 3.mp3', '3.mp3'],
    ])
    expect((await local.storedMarks()).find(({ uid }) => uid === 'u')).toMatchObject({ filename: '2.mp3' })
    await rescan(['0.mp3', '1.mp3', '2.mp3', '3.mp3'])
    expect(await opened()).toEqual([
      ['в 2.mp3', '2.mp3'],
      ['в 3.mp3', '3.mp3'],
    ])
    expect(ask).not.toHaveBeenCalled()
  })

  it('another file has the name of the chapter with a bookmark: the listener is asked, the server hears of it', async () => {
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    await local.saveMark({ id: 1, bookId: ID, track: 1, time: 5, note: 'в 2.mp3', ts: '', uid: 'u', seen: 'rev' })
    const scan = async (sizes: Record<string, number>) => {
      folder(Object.keys(sizes), false, sizes)
      await scanner.scan()
      return (await apply()).length
    }
    await scan({ '1.mp3': 100, '2.mp3': 200, '3.mp3': 300 })
    expect(await scan({ '1.mp3': 100, '2.mp3': 300 })).toBe(0)
    expect(ask).toHaveBeenCalledWith('В «Кобзар» больше нет глав с закладками (1). Удалить эти закладки?')
    // A book that opens asks nothing
    await take(ID)
    expect(ask).toHaveBeenCalledOnce()
    expect([names().length, (await marks()).length]).toEqual([3, 2])

    ask.mockReturnValue(true)
    expect(await scan({ '1.mp3': 100, '2.mp3': 300 })).toBe(1)
    expect(await opened()).toEqual([['в 3.mp3', '2.mp3']])
    expect((await local.storedMarks()).find(({ uid }) => uid === 'u')).toMatchObject({ deleted: true })
  })

  it('the chapter that plays is gone: the player closes', async () => {
    player.currentBook.value = { id: ID }
    player.currentTrackIndex.value = 0
    await rescan(['2.mp3', '3.mp3'])
    expect(player.closePlayer).toHaveBeenCalled()
  })

  it('a bookmark of the account gets the name of its file there too, and keeps the number', async () => {
    await local.saveMark({ id: 1, bookId: ID, track: 1, time: 5, note: 'n', ts: '', uid: 'u', seen: 'rev' } as never)
    await rescan(['0.mp3', '1.mp3', '2.mp3', '3.mp3'])
    const stored = (await local.storedMarks()).filter(({ note }) => note === 'n')
    expect(stored).toMatchObject([{ uid: 'u', track: 1, filename: '2.mp3' }])
    expect(await marks()).toContainEqual([2, 'n'])
  })

  it('its file has another name that does not tell the chapter: for the account it is another bookmark', async () => {
    const mark = { id: 1, bookId: ID, track: 1, filename: '2.mp3', time: 5, note: 'n', ts: '', uid: 'u', seen: 'rev' }
    await local.saveMark(mark)
    const sized = { '1.mp3': 100, '2.mp3': 200, '3.mp3': 300 }
    for (const sizes of [sized, { '1.mp3': 100, 'Дорога.mp3': 200, '3.mp3': 300 }]) {
      folder(Object.keys(sizes).sort(), false, sizes)
      await scanner.scan()
      await apply()
    }
    const stored = (await local.storedMarks()).filter(({ note }) => note === 'n')
    expect(stored).toMatchObject([
      { uid: 'u', filename: '2.mp3', deleted: true },
      { track: 2, filename: 'Дорога.mp3', time: 5 },
    ])
    expect(stored[1]).not.toHaveProperty('uid')
  })

  it('a second part with the same names: the place stays in its file', async () => {
    scanner.editFsBook(ID, 'Кобзар', '')
    await rescan(['Вступ.mp3', 'Дорога.mp3'])
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify({ track_index: 1, position: 9, filename: 'Дорога.mp3' }))
    await rescan(['01 Дорога.mp3', '02 Вступ.mp3'])
    expect(place()).toMatchObject({ track_index: 0, position: 9, filename: '01 Дорога.mp3' })
    expect(settleNativePlace).toHaveBeenCalledWith(ID, expect.any(Array))
  })

  it('a folder that could not be read whole or is empty changes nothing', async () => {
    expect(await rescan(['1.mp3'], true)).toEqual([])
    expect(await rescan([])).toEqual([])
    expect(names()).toHaveLength(3)
  })

  it('the place in a chapter this phone never had waits for it, and the file that came is found', async () => {
    const far = { track_index: 7, position: 40, filename: '8.mp3' }
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(far))
    await rescan(['1.mp3', '2.mp3', '3.mp3', '4.mp3'])
    expect(place()).toEqual(far)

    player.currentBook.value = { id: ID }
    player.chapterMissing.value = '8'
    folder(['1.mp3', '2.mp3', '3.mp3', '4.mp3', '8.mp3'])
    await follow(ID)
    expect(names()).toHaveLength(5)
    expect(place()).toMatchObject({ track_index: 4, position: 40 })
    expect(player.closePlayer).not.toHaveBeenCalled()
  })

  it('the file of the place is gone: the place waits for it, and goes on once it is back', async () => {
    const at = { track_index: 1, position: 40, filename: '2.mp3', updated: '2026-12-26T09:00:00Z' }
    const former = { track_index: 2, position: 7, filename: '3.mp3', updated: '2026-12-25T09:00:00Z' }
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify({ ...at, former }))
    await rescan(['1.mp3', '3.mp3'])
    expect(names()).toEqual(['1.mp3', '3.mp3'])
    expect(place()).toMatchObject({ ...at, former: { track_index: 1, position: 7 } })
    await rescan(['1.mp3', '3.mp3', '4.mp3'])
    expect(place()).toMatchObject(at)
    await rescan(['0.mp3', '1.mp3', '2.mp3', '3.mp3', '4.mp3'])
    expect(place()).toMatchObject({ ...at, track_index: 2, former: { track_index: 3, position: 7 } })
  })

  it('the file of the place is gone and the next one got its number: that one is not played from the middle', async () => {
    await rescan(['01 Вступ.mp3', '02 Дорога.mp3', '03 Дім.mp3'])
    const at = { track_index: 1, position: 40, filename: '02 Дорога.mp3', updated: '2026-12-26T09:00:00Z' }
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(at))
    await rescan(['01 Вступ.mp3', '02 Дім.mp3'])
    expect(place()).toMatchObject({ track_index: 1, position: 0, filename: '02 Дім.mp3' })
  })

  it('a place without a name of the file is not taken for that of another one', async () => {
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify({ track_index: 1, position: 40 }))
    await rescan(['1.mp3', '3.mp3'])
    expect(place()).toMatchObject({ position: 40, filename: '2.mp3' })
  })

  it('the chapter in the player is renamed: the player gets its new file; gone: nothing is taken away', async () => {
    player.currentBook.value = { id: ID }
    player.currentTrackIndex.value = 1
    folder(['1.mp3', '3.mp3'])
    await follow(ID)
    expect(names()).toHaveLength(3)
    folder(['1.mp3', 'Глава 2.mp3', '3.mp3'])
    await follow(ID)
    expect(names()).toEqual(['1.mp3', '3.mp3', 'Глава 2.mp3'])
    expect(player.reorderTracks).toHaveBeenCalledWith(ID, [0, 2, 1], expect.any(Array))
  })

  it('two scans at once, or a look by the player in the middle of one: the bookmarks move once', async () => {
    folder(['0.mp3', '1.mp3', '2.mp3', '3.mp3'])
    player.currentBook.value = { id: ID }
    await Promise.all([scanner.scan(), scanner.scan()])
    await Promise.all([follow(ID), apply(), apply()])
    expect(names()).toHaveLength(4)
    expect(await marks()).toEqual([
      [2, 'в 2.mp3'],
      [3, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 3, position: 40 })
  })

  it('a book opens in the middle of a scan: the bookmarks move once', async () => {
    folder(['0.mp3', '1.mp3', '2.mp3', '3.mp3'])
    await scanner.scan()
    // The phone engine answers one of them later
    settleNativePlace.mockImplementationOnce(async () => {})
    settleNativePlace.mockImplementationOnce(() => new Promise((done) => setTimeout(done, 20)))
    await Promise.all([apply(), take(ID)])
    expect(await marks()).toEqual([
      [2, 'в 2.mp3'],
      [3, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 3, position: 40 })
  })

  it('a book corrected or deleted while the scan was going stays so', async () => {
    folder(['1.mp3', '2.mp3', '3.mp3', '4.mp3'])
    await scanner.scan()
    scanner.editFsBook(ID, 'Нова назва', 'Шевченко')
    expect((await apply()).map((book) => book.title)).toEqual(['Нова назва'])
    expect(scanner.getFsBook(ID)).toMatchObject({ title: 'Нова назва', author: 'Шевченко' })

    folder(['1.mp3', '2.mp3', '3.mp3'])
    await scanner.scan()
    scanner.removeFsBook(ID)
    expect(await apply()).toEqual([])
    expect(scanner.getFsBook(ID)).toBeUndefined()
  })

  it('only the letters of a name are others: the phone finds the file by the former name too', async () => {
    await rescan(['глава 1.mp3', 'глава 2.mp3', 'глава 3.mp3'])
    const now = ['Глава 1.mp3', 'Глава 2.mp3', 'Глава 3.mp3', 'Глава 4.mp3']
    folder(now)
    const there = new Set(now.map((name) => `${FOLDER}/${name}`.toLowerCase()))
    vi.mocked(Filesystem.stat).mockImplementation((async ({ path }: { path: string }) => {
      if (!there.has(path.toLowerCase())) throw new Error('ENOENT')
      return {}
    }) as never)
    await scanner.scan()
    expect(await apply()).toHaveLength(1)
    expect(names()).toEqual(now)
    expect(place()).toMatchObject({ track_index: 2, position: 40 })
  })

  it('a chapter was put between numbered ones: everything stays with the names, not with the numbers', async () => {
    await rescan(['01 Вступ.mp3', '02 Дорога.mp3', '03 Дім.mp3'])
    await rescan(['01 Вступ.mp3', '02 Річка.mp3', '03 Дорога.mp3', '04 Дім.mp3'])
    expect(await marks()).toEqual([
      [2, 'в 2.mp3'],
      [3, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 3, position: 40, filename: '04 Дім.mp3' })
  })

  it('numbered files got the names of each other: everything stays with the sound, told by the sizes', async () => {
    const sized = (...sizes: number[]) => {
      const names = sizes.map((_, i) => `${i + 1}.mp3`)
      folder(names, false, Object.fromEntries(names.map((name, i) => [name, sizes[i]!])))
    }
    const scan = async () => {
      await scanner.scan()
      return (await apply()).length
    }
    // A book of before the sizes, then other tags in its files
    sized(100, 200, 300)
    expect(await scan()).toBe(0)
    sized(101, 202, 303)
    expect(await scan()).toBe(0)

    sized(101, 303, 202)
    expect(await scan()).toBe(1)
    expect(names()).toEqual(['1.mp3', '2.mp3', '3.mp3'])
    expect(await marks()).toEqual([
      [2, 'в 2.mp3'],
      [1, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 1, position: 40, filename: '2.mp3' })
    expect(await scan()).toBe(0)

    sized(50, 101, 303, 202)
    expect(await scan()).toBe(1)
    expect(await marks()).toEqual([
      [3, 'в 2.mp3'],
      [2, 'в 3.mp3'],
    ])
    expect(place()).toMatchObject({ track_index: 2, position: 40, filename: '3.mp3' })
  })

  it('the file of the place is gone, and the next one got its name: the place does not wait in another chapter', async () => {
    const sized = (sizes: number[]) => {
      const names = sizes.map((_, i) => `${i + 1}.mp3`)
      folder(names, false, Object.fromEntries(names.map((name, i) => [name, sizes[i]!])))
    }
    const scan = async () => {
      await scanner.scan()
      await apply()
    }
    sized([100, 200, 300])
    await scan()
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify({ track_index: 1, position: 40, filename: '2.mp3' }))
    sized([100, 300])
    await scan()
    expect(place()).toMatchObject({ track_index: 1, position: 0, filename: '2.mp3' })
  })

  it('a file of the listener under the name of one Leerio wrote is never taken for it', async () => {
    const written = { size: 100, modified: 1000 }
    const tracks = scanner.getFsBook(ID)!.tracks.map((track, i) => ({ ...track, size: (i + 1) * 100 }))
    scanner.saveFsBook({ ...scanner.getFsBook(ID)!, tracks: [{ ...tracks[0]!, written }, ...tracks.slice(1)] })
    folder(['1.mp3', '2.mp3', '3.mp3'], false, { '1.mp3': 200, '2.mp3': 100, '3.mp3': 300 })
    await scanner.scan()
    expect(await apply()).toHaveLength(1)
    expect(scanner.getFsBook(ID)!.tracks.map((track) => track.written)).toEqual([undefined, undefined, undefined])
  })

  it('full storage: everything stays as it was', async () => {
    const original = localStorage.setItem.bind(localStorage)
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'leerio_fs_books') throw new DOMException('full', 'QuotaExceededError')
      original(key, value)
    })
    expect(await rescan(['0.mp3', '1.mp3', '2.mp3', '3.mp3'])).toEqual([])
    write.mockRestore()
    expect(names()).toHaveLength(3)
    expect(await marks()).toEqual([
      [1, 'в 2.mp3'],
      [2, 'в 3.mp3'],
    ])
  })
})
