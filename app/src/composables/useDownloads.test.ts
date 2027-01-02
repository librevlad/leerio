import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAll } from '../test/idbMemory'
import type { Book, Track } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, convertFileSrc: (uri: string) => uri },
  registerPlugin: () => ({}),
}))
const api = vi.hoisted(() => ({ getBooks: vi.fn(), getUserBooks: vi.fn() }))
vi.mock('../api', () => ({
  api,
  apiUrl: (path: string) => path,
  audioUrl: (id: string, track: number) => `/audio/${id}/${track}`,
  coverUrl: (id: string) => `/cover/${id}`,
  userBookCoverUrl: (slug: string) => `/user-cover/${slug}`,
}))

/** Files on the phone, by path */
const disk = new Map<string, string>()
const downloadFile = vi.fn<(options: { url: string; path: string }) => Promise<void>>()
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' },
  Filesystem: {
    mkdir: async () => {},
    writeFile: async ({ path, data }: { path: string; data: string }) => void disk.set(path, data),
    readFile: async ({ path }: { path: string }) => {
      if (!disk.has(path)) throw new Error('no file')
      return { data: disk.get(path) }
    },
    rmdir: async ({ path }: { path: string }) => {
      for (const file of disk.keys()) if (file.startsWith(`${path}/`)) disk.delete(file)
    },
    getUri: async ({ path }: { path: string }) => ({ uri: path }),
    downloadFile: (options: { url: string; path: string }) => downloadFile(options),
  },
}))

const book = { id: '7', title: 'Кобзар', author: 'Шевченко', category: '' } as Book
const tracks = [0, 1, 2, 3].map((index) => ({ index, filename: `${index}.mp3`, size_bytes: 100 }) as unknown as Track)

/** The app started anew on the same phone */
async function openApp() {
  vi.resetModules()
  const { useDownloads } = await import('./useDownloads')
  const dl = useDownloads()
  await dl.init()
  return dl
}
const audioFiles = () => [...disk.keys()].filter((path) => path.startsWith('leerio/books/'))

beforeEach(() => {
  disk.clear()
  clearAll()
  api.getBooks.mockReset().mockResolvedValue([])
  api.getUserBooks.mockReset().mockResolvedValue([])
  downloadFile.mockReset().mockImplementation(async ({ url, path }) => void disk.set(path, url))
})

describe('useDownloads', () => {
  it('downloads the whole book', async () => {
    const dl = await openApp()
    expect(await dl.downloadBook(book, tracks)).toBe(true)
    expect(dl.isBookDownloaded('7')).toBe(true)
    expect(dl.totalDownloadedSize.value).toBe(400)
    expect(dl.isBookDownloading('7')).toBe(false)
  })

  it('a lost connection keeps the finished tracks, says so, and only the rest is downloaded next time', async () => {
    let dl = await openApp()
    downloadFile.mockImplementation(async ({ url, path }) => {
      if (url.endsWith('/2')) throw new Error('Unable to resolve host')
      disk.set(path, url)
    })
    expect(await dl.downloadBook(book, tracks)).toBe(false)
    expect(dl.isBookDownloaded('7')).toBe(false)
    expect(dl.downloadedPart('7')).toEqual({ tracks: 2, total: 4 })

    dl = await openApp()
    expect(dl.downloadedPart('7')).toEqual({ tracks: 2, total: 4 })
    expect(dl.isTrackDownloaded('7', 1)).toBe(true)
    expect(dl.isTrackDownloaded('7', 2)).toBe(false)
    const { useLocalData } = await import('./useLocalData')
    expect(await useLocalData().getTrackMeta('7')).toHaveLength(4)

    downloadFile.mockClear().mockImplementation(async ({ url, path }) => void disk.set(path, url))
    expect(await dl.downloadBook(book, tracks)).toBe(true)
    expect(downloadFile.mock.calls.map(([o]) => o.url)).toEqual(['/audio/7/2', '/audio/7/3'])
    expect(dl.isBookDownloaded('7')).toBe(true)
  })

  it('an app killed half-way finds what it had finished', async () => {
    const dl = await openApp()
    downloadFile.mockImplementation(({ url, path }) => {
      if (url.endsWith('/1')) return new Promise(() => {})
      disk.set(path, url)
      return Promise.resolve()
    })
    void dl.downloadBook(book, tracks)
    await vi.waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(2))
    expect((await openApp()).downloadedPart('7')).toEqual({ tracks: 1, total: 4 })
  })

  it('cancelling is not a failure and keeps what is there', async () => {
    const dl = await openApp()
    downloadFile.mockImplementation(async ({ url, path }) => {
      disk.set(path, url)
      if (url.endsWith('/1')) dl.cancelDownload('7')
    })
    expect(await dl.downloadBook(book, tracks)).toBe(true)
    expect(dl.downloadedPart('7')).toEqual({ tracks: 2, total: 4 })
  })

  it('deleting while it downloads leaves nothing behind', async () => {
    const dl = await openApp()
    downloadFile.mockImplementation(async ({ url, path }) => {
      if (url.endsWith('/2')) await dl.deleteBook('7')
      else disk.set(path, url)
    })
    await dl.downloadBook(book, tracks)
    expect(dl.downloadedPart('7')).toBeNull()
    expect(audioFiles()).toEqual([])
    expect((await openApp()).downloadedBooks.value).toEqual([])
  })

  it('a book downloaded by an earlier version is whole', async () => {
    const old = { bookId: '7', title: 'Кобзар', tracks: [{ index: 0 }], totalSize: 1 }
    disk.set('leerio/downloads.json', JSON.stringify({ books: { '7': old } }))
    expect((await openApp()).isBookDownloaded('7')).toBe(true)
  })

  it('a personal book downloaded by an earlier version is shown to its owner only', async () => {
    const old = (bookId: string) => ({ bookId, title: bookId, tracks: [{ index: 0 }], totalSize: 1 })
    disk.set(
      'leerio/downloads.json',
      JSON.stringify({ books: { '7': old('7'), '8': old('8'), 'ub:anna:x': old('ub:anna:x') } }),
    )
    const shownTo = async (account: string) => {
      localStorage.setItem('leerio_data_owner', account)
      return (await openApp()).downloadedBooks.value.map((b) => b.bookId)
    }
    api.getBooks.mockRejectedValue(new TypeError('Failed to fetch'))
    api.getUserBooks.mockRejectedValue(new Error('401'))
    expect(await shownTo('')).toEqual([])
    api.getBooks.mockResolvedValue([{ id: '7' }])
    expect(await shownTo('')).toEqual(['7'])
    api.getUserBooks.mockResolvedValue([])
    expect(await shownTo('boris')).toEqual(['7'])
    api.getUserBooks.mockResolvedValue([{ id: '8' }])
    expect(await shownTo('anna')).toEqual(['7', '8', 'ub:anna:x'])
    // Known from now on, also without a connection
    api.getUserBooks.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await shownTo('anna')).toEqual(['7', '8', 'ub:anna:x'])
    expect(await shownTo('')).toEqual(['7'])
  })

  it('keeps the cover with the book, also after a restart, and drops it with the book', async () => {
    const path = 'leerio/books/7/cover.jpg'
    let dl = await openApp()
    await dl.downloadBook({ ...book, has_cover: true }, tracks)
    expect(disk.get(path)).toBe('/cover/7')
    dl = await openApp()
    expect(dl.coverOf('7')).toBe(path)
    await dl.deleteBook('7')
    expect(dl.coverOf('7')).toBeUndefined()
    expect(audioFiles()).toEqual([])
  })

  it('a cover that did not come is no failure and is fetched at the next start', async () => {
    let online = false
    downloadFile.mockImplementation(async ({ url, path }) => {
      if (url.startsWith('/cover') && !online) throw new Error('Unable to resolve host')
      disk.set(path, url)
    })
    let dl = await openApp()
    expect(await dl.downloadBook({ ...book, has_cover: true }, tracks)).toBe(true)
    expect(dl.coverOf('7')).toBeUndefined()

    await (await import('./useLocalData')).useLocalData().setBooks([{ ...book, has_cover: true }], null)
    online = true
    dl = await openApp()
    await vi.waitFor(() => expect(dl.coverOf('7')).toBe('leerio/books/7/cover.jpg'))
  })

  it('on a server that knows it by another number it plays as before, and its number is free for another book', async () => {
    const viy = { id: '8', title: 'Вий', author: 'Гоголь', category: '', folder: 'Вий' } as Book
    const kobzar = { ...book, folder: 'Кобзар', has_cover: true }
    const dl = await openApp()
    const { renumber, useLocalData } = await import('./useLocalData')
    await useLocalData().setBooks([kobzar, viy], null)
    await dl.downloadBook(kobzar, tracks)
    await dl.downloadBook(viy, tracks)
    // Downloaded by an earlier version, which did not write the folder down
    delete dl.meta.value.books['8']!.folder
    const sound = async (id: string) => disk.get((await dl.getLocalAudioUrl(id, 1)) ?? '')

    await renumber([{ ...viy, id: '7' }], null)
    expect(await sound('7')).toBe('/audio/8/1')
    expect(await sound('was:/Кобзар')).toBe('/audio/7/1')
    expect(disk.get(dl.coverOf('was:/Кобзар')!)).toBe('/cover/7')
    expect(await useLocalData().getTrackMeta('was:/Кобзар')).toEqual(tracks)

    await renumber([kobzar, { ...viy, id: '1' }], null)
    expect(await sound('1')).toBe('/audio/8/1')
    expect(await sound('7')).toBe('/audio/7/1')
    const kaidash = { ...book, id: '8', title: 'Кайдаш', folder: 'Кайдаш' }
    downloadFile.mockImplementation(async ({ url, path }) => void disk.set(path, `new ${url}`))
    await dl.downloadBook(kaidash, tracks)
    expect(await sound('8')).toBe('new /audio/8/1')
    expect(await sound('1')).toBe('/audio/8/1')
    await dl.deleteBook('8')
    expect(await sound('1')).toBe('/audio/8/1')
  })

  it('the sound of a book does not go over to one whose folder has the same name in another category', async () => {
    const one = { ...book, id: '1', category: 'Бизнес', folder: 'Двойник', key: 'a' }
    const two = { ...book, id: '2', category: 'Саморазвитие', folder: 'Двойник', key: 'b' }
    const dl = await openApp()
    const { renumber, useLocalData } = await import('./useLocalData')
    await useLocalData().setBooks([one, two], null)
    await dl.downloadBook(one, tracks)
    await renumber([{ ...two, id: '1' }], null)
    expect(dl.isBookDownloaded('1')).toBe(false)
    await renumber(
      [
        { ...two, id: '1' },
        { ...one, id: '9' },
      ],
      null,
    )
    expect(dl.isBookDownloaded('9')).toBe(true)
  })

  it('a corrected book shows its new name and cover, and the one taken away is gone', async () => {
    const dl = await openApp()
    const own = { ...book, id: 'ub:me:a', has_cover: true }
    await dl.downloadBook(own, tracks)
    const before = dl.coverOf(own.id)
    await dl.changeBook(own.id, 'Гайдамаки', 'Ш', true)
    expect(dl.meta.value.books[own.id]).toMatchObject({ title: 'Гайдамаки', author: 'Ш' })
    expect(dl.coverOf(own.id)).toMatch(/cover\.jpg\?\d+$/)
    expect(dl.coverOf(own.id)).not.toBe(before)
    await dl.changeBook(own.id, 'Гайдамаки', 'Ш', false)
    expect(dl.coverOf(own.id)).toBeUndefined()
  })
})
