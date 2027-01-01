import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { CloudBook, CloudFile } from './useCloud'

const { fs, http, device, transfer } = vi.hoisted(() => ({
  fs: {
    readFile: vi.fn(),
    stat: vi.fn(),
    mkdir: vi.fn(),
    downloadFile: vi.fn(),
    rename: vi.fn(),
    deleteFile: vi.fn(),
    rmdir: vi.fn(),
  },
  http: { get: vi.fn() },
  device: { native: true, transfer: false },
  transfer: { download: vi.fn(), verify: vi.fn(), cancel: vi.fn() },
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => device.native, isPluginAvailable: () => device.transfer },
  CapacitorHttp: http,
  registerPlugin: (name: string) => (name === 'CloudTransfer' ? transfer : { request: vi.fn() }),
}))
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: fs,
  Directory: { External: 'EXTERNAL', ExternalStorage: 'EXTERNAL_STORAGE' },
  Encoding: { UTF8: 'utf8' },
}))

const KEY = { endpoint: 'https://acc.r2.cloudflarestorage.com', bucket: 'leerio-books', accessKey: 'a', secretKey: 's' }
const FOLDER = 'Оливия Фокс Кабейн «Харизма» [чит. Татьяна Оверченко]'
const file = (name: string, size: number, folder = FOLDER): CloudFile => ({
  key: `books/${folder}/${name}`,
  name,
  size,
})
const charisma = { folder: FOLDER, files: [file('10.mp3', 30), file('02.mp3', 20), file('01.mp3', 10)], bytes: 60 }

/** Files on the device: path → size */
let disk: Map<string, number>
/** What each downloaded path should weigh; `cut` paths arrive one byte short */
let remote: Map<string, number>
let cut: Set<string>
let offline: Set<string>

function serve(books: { folder: string; files: CloudFile[] }[]) {
  remote = new Map(books.flatMap((b) => b.files.map((f) => [`Audiobooks/${b.folder}/${f.name}`, f.size] as const)))
  http.get.mockResolvedValue({ status: 200, data: { version: 1, books } })
}

/** Fresh modules: state is read from localStorage on import */
async function load() {
  vi.resetModules()
  const cloud = await import('./useCloud')
  const scanner = await import('./useFileScanner')
  return { ...cloud.useCloud(), parseLibrary: cloud.parseLibrary, fsBooks: scanner.useFileScanner().fsBooks }
}

const downloaded = () =>
  fs.downloadFile.mock.calls.map(([o]) =>
    (o as { path: string }).path
      .split('/')
      .pop()
      ?.replace(/\.leerio-part$/, ''),
  )

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  device.native = true
  device.transfer = false
  disk = new Map()
  cut = new Set()
  offline = new Set()
  fs.readFile.mockResolvedValue({ data: JSON.stringify(KEY) })
  fs.mkdir.mockResolvedValue(undefined)
  fs.stat.mockImplementation(({ path }: { path: string }) =>
    disk.has(path)
      ? Promise.resolve({ type: 'file', size: disk.get(path), mtime: 1000 })
      : Promise.reject(new Error('missing')),
  )
  fs.downloadFile.mockImplementation(({ path }: { path: string }) => {
    const final = path.replace(/\.leerio-part$/, '')
    if (offline.has(final)) return Promise.reject(new Error('Unable to resolve host'))
    disk.set(path, (remote.get(final) ?? 0) - (cut.has(final) ? 1 : 0))
    return Promise.resolve({ path })
  })
  fs.deleteFile.mockImplementation(async ({ path }: { path: string }) => {
    if (!disk.delete(path)) throw new Error('missing')
  })
  fs.rmdir.mockResolvedValue(undefined)
  fs.rename.mockImplementation(async ({ from, to }: { from: string; to: string }) => {
    disk.set(to, disk.get(from)!)
    disk.delete(from)
  })
  serve([charisma])
})

describe('useCloud — the key', () => {
  it('no cloud.json on the device: no cloud, nothing is fetched', async () => {
    fs.readFile.mockRejectedValue(new Error('File does not exist'))
    const cloud = await load()
    await cloud.init()
    await cloud.refresh()
    expect(cloud.available.value).toBe(false)
    expect(http.get).not.toHaveBeenCalled()
  })

  it('in the browser there is no cloud and the device is not asked', async () => {
    device.native = false
    const cloud = await load()
    await cloud.init()
    expect(cloud.available.value).toBe(false)
    expect(fs.readFile).not.toHaveBeenCalled()
  })

  it('cloud.json saved with a BOM (Windows Notepad) still connects', async () => {
    fs.readFile.mockResolvedValue({ data: String.fromCharCode(0xfeff) + JSON.stringify(KEY) + '\r\n' })
    const cloud = await load()
    await cloud.init()
    expect(cloud.available.value).toBe(true)
  })

  it('a key without its secret does not count', async () => {
    fs.readFile.mockResolvedValue({ data: JSON.stringify({ ...KEY, secretKey: '' }) })
    const cloud = await load()
    await cloud.init()
    expect(cloud.available.value).toBe(false)
  })
})

describe('useCloud — the list', () => {
  it('reads library.json with a signed link and keeps the list for offline', async () => {
    const cloud = await load()
    await cloud.init()
    await cloud.refresh()
    expect(http.get.mock.calls[0]![0].url).toMatch(
      /^https:\/\/acc\.r2\.cloudflarestorage\.com\/leerio-books\/library\.json\?X-Amz-/,
    )
    expect(cloud.books.value).toEqual([charisma])
    expect(cloud.listError.value).toBe(false)

    // Next start without a network: the saved list, and a word that it may be old
    http.get.mockRejectedValue(new Error('offline'))
    const again = await load()
    await again.init()
    await again.refresh()
    expect(again.books.value).toEqual([charisma])
    expect(again.listError.value).toBe(true)
  })

  it('rejects negative sizes, duplicate paths and backslashes', async () => {
    const { parseLibrary } = await load()
    const books = [
      { folder: 'A', files: [file('01.mp3', -1, 'A')] },
      { folder: 'B', files: [file('01.mp3', 1, 'B'), file('01.mp3', 2, 'B')] },
      { folder: 'C', files: [file('..\\\\bad.mp3', 1, 'C')] },
      { folder: 'D', files: [file('01.mp3.leerio-part', 1, 'D')] },
      { folder: 'E', files: [file('cover.jpg', 1, 'E')] },
    ]
    expect(parseLibrary({ books })).toEqual([])
  })

  it('drops books that are malformed or point outside their folder', async () => {
    const { parseLibrary } = await load()
    const ok = { folder: 'A', files: [file('CD1/01.mp3', 5, 'A')] }
    expect(
      parseLibrary({
        books: [
          ok,
          { folder: '../Download', files: [file('01.mp3', 5)] },
          { folder: 'B', files: [file('../../x.mp3', 5)] },
          { folder: 'C/D', files: [file('01.mp3', 5)] },
          { folder: 'E', files: [] },
          { folder: 'F', files: [{ key: 'k', name: '01.mp3' }] },
        ],
      }),
    ).toEqual([{ ...ok, bytes: 5 }])
    expect(parseLibrary(null)).toEqual([])
  })
})

describe('useCloud — downloading', () => {
  it('uses native transfer and validates pre-existing files when SHA-256 is supplied', async () => {
    const sha256 = 'a'.repeat(64)
    const book = {
      folder: FOLDER,
      files: [
        { ...file('01.mp3', 10), sha256 },
        { ...file('02.mp3', 20), sha256 },
      ],
      bytes: 30,
    }
    device.transfer = true
    disk.set(`Audiobooks/${FOLDER}/01.mp3`, 10)
    transfer.verify.mockResolvedValue({ valid: true })
    transfer.download.mockImplementation(async ({ path, size }: { path: string; size: number }) => {
      disk.set(path + '.leerio-part', size)
    })
    const cloud = await load()
    await cloud.init()
    cloud.download(book)
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())
    expect(transfer.verify).toHaveBeenCalledWith({ path: `Audiobooks/${FOLDER}/01.mp3`, size: 10, sha256 })
    expect(transfer.download).toHaveBeenCalledWith(
      expect.objectContaining({ path: `Audiobooks/${FOLDER}/02.mp3`, size: 20, sha256 }),
    )
    expect(fs.downloadFile).not.toHaveBeenCalled()
  })

  it('does not accept a same-size local file with a mismatched SHA-256', async () => {
    device.transfer = true
    disk.set(`Audiobooks/${FOLDER}/01.mp3`, 10)
    transfer.verify.mockResolvedValue({ valid: false })
    const cloud = await load()
    await cloud.init()
    cloud.download({ folder: FOLDER, files: [{ ...file('01.mp3', 10), sha256: 'a'.repeat(64) }], bytes: 10 })
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    expect(transfer.download).not.toHaveBeenCalled()
  })

  it('recovers a failed download after restarting the app', async () => {
    offline.add(`Audiobooks/${FOLDER}/02.mp3`)
    let cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    cloud = await load()
    await cloud.init()
    expect(cloud.jobs.value[FOLDER]?.state).toBe('failed')
    offline.clear()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())
  })

  it('does not overwrite a conflicting file from the user', async () => {
    const path = `Audiobooks/${FOLDER}/10.mp3`
    disk.set(path, 999)
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    expect(disk.get(path)).toBe(999)
  })

  it('a book goes to Audiobooks/<folder>/ and joins My Library, tracks in file order', async () => {
    disk.set(`Audiobooks/${FOLDER}/01.mp3`, 10) // already there in full
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())

    expect(downloaded()).toEqual(['10.mp3', '02.mp3'])
    expect(fs.mkdir).toHaveBeenCalledWith(expect.objectContaining({ path: `Audiobooks/${FOLDER}` }))
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toMatchObject({
      title: 'Харизма',
      author: 'Оливия Фокс Кабейн',
      folderPath: `Audiobooks/${FOLDER}`,
      sizeBytes: 60,
    })
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]!.tracks.map((t) => t.filename)).toEqual(['01.mp3', '02.mp3', '10.mp3'])
    expect(cloud.jobs.value[FOLDER]).toBeUndefined()
  })

  it('only files it brought itself are marked as its own, also those of an earlier try', async () => {
    disk.set(`Audiobooks/${FOLDER}/01.mp3`, 10)
    offline.add(`Audiobooks/${FOLDER}/02.mp3`)
    let cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))

    offline.clear()
    cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]!.tracks.map((t) => [t.filename, t.written])).toEqual([
      ['01.mp3', undefined],
      ['02.mp3', { size: 20, modified: 1000 }],
      ['10.mp3', { size: 30, modified: 1000 }],
    ])
  })

  it('a dropped connection leaves no half book; the retry fetches only what is missing', async () => {
    offline.add(`Audiobooks/${FOLDER}/02.mp3`)
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeUndefined()

    offline.clear()
    fs.downloadFile.mockClear()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())
    expect(downloaded()).toEqual(['02.mp3', '01.mp3'])
  })

  it('a file that arrives short is a failure, not a finished book', async () => {
    cut.add(`Audiobooks/${FOLDER}/01.mp3`)
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeUndefined()
  })

  it('one book at a time: the second waits, a second tap changes nothing', async () => {
    const other = {
      folder: 'Брайан Трейси «Нет оправданий!»',
      files: [file('01.mp3', 7, 'Брайан Трейси «Нет оправданий!»')],
      bytes: 7,
    }
    serve([charisma, other])
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const plain = fs.downloadFile.getMockImplementation()!
    fs.downloadFile.mockImplementationOnce(async (o: { path: string }) => {
      await gate
      return plain(o)
    })

    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    cloud.download(other)
    cloud.download(charisma)
    await vi.waitFor(() => expect(fs.downloadFile).toHaveBeenCalledTimes(1))
    expect(cloud.jobs.value[FOLDER]?.state).toBe('downloading')
    expect(cloud.jobs.value[other.folder]?.state).toBe('queued')
    await new Promise((r) => setTimeout(r, 20))
    expect(fs.downloadFile).toHaveBeenCalledTimes(1) // the gate holds the first file; nothing else starts

    release()
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${other.folder}`]).toBeDefined())
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined()
    expect(fs.downloadFile).toHaveBeenCalledTimes(4)
  })
})

describe('useCloud — cancelling', () => {
  const path = (name: string, folder = FOLDER) => `Audiobooks/${folder}/${name}`
  const other = { folder: 'Інша', files: [file('01.mp3', 7, 'Інша')], bytes: 7 }
  const queue = () => JSON.parse(localStorage.getItem('leerio_cloud_pending') || '[]').map((b: CloudBook) => b.folder)

  /** The native transfer as it is: writes its two files, then hangs until it is cancelled or let go */
  let finish: () => void
  function hangOn(name: string) {
    device.transfer = true
    transfer.download.mockImplementation(({ path, size }: { path: string; size: number }) => {
      disk.set(`${path}.leerio-part`, path.endsWith(name) ? 1 : size)
      disk.set(`${path}.leerio-etag`, 1)
      if (!path.endsWith(name)) return Promise.resolve()
      return new Promise<void>((resolve, reject) => {
        finish = () => {
          disk.set(`${path}.leerio-part`, size)
          resolve()
        }
        transfer.cancel.mockImplementation(async () => reject(new Error('Cloud transfer failed')))
      })
    })
  }

  beforeEach(() => serve([charisma, other]))

  it('the book on its way stops, its files go, and the next one is downloaded', async () => {
    disk.set(path('01.mp3'), 10) // the listener's own
    hangOn('02.mp3')
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    cloud.download(other)
    await vi.waitFor(() => expect(disk.has(path('02.mp3.leerio-part'))).toBe(true))
    expect(disk.has(path('10.mp3'))).toBe(true)

    expect(await cloud.cancel(FOLDER)).toBe(true)
    expect(transfer.cancel).toHaveBeenCalledTimes(1)
    expect(cloud.jobs.value[FOLDER]).toBeUndefined()
    await vi.waitFor(() => expect(cloud.fsBooks.value['fs:Інша']).toBeDefined())
    expect([...disk.keys()].sort()).toEqual([path('01.mp3'), path('01.mp3', 'Інша')].sort())
    expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeUndefined()
    expect(queue()).toEqual([])
  })

  it('a transfer that ended at the same moment does not finish the book', async () => {
    hangOn('01.mp3')
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(disk.has(path('01.mp3.leerio-part'))).toBe(true))
    transfer.cancel.mockImplementation(async () => finish())
    await cloud.cancel(FOLDER)
    expect(disk.size).toBe(0)
    expect(cloud.fsBooks.value).toEqual({})
  })

  it('a queued book leaves the queue, the one on its way goes on', async () => {
    hangOn('02.mp3')
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    cloud.download(other)
    await vi.waitFor(() => expect(disk.has(path('02.mp3.leerio-part'))).toBe(true))
    await cloud.cancel(other.folder)
    expect(transfer.cancel).not.toHaveBeenCalled()
    expect(queue()).toEqual([FOLDER])
    finish()
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())
    expect(cloud.fsBooks.value['fs:Інша']).toBeUndefined()
  })

  it('a failed book is cancelled after a restart too, with what it had brought', async () => {
    offline.add(path('02.mp3'))
    let cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    expect([...disk.keys()]).toEqual([path('10.mp3')])
    cloud = await load()
    await cloud.init()
    await cloud.cancel(FOLDER)
    expect(disk.size).toBe(0)
    expect(queue()).toEqual([])
    expect((await load()).jobs.value).toEqual({})
  })

  it('files Android keeps: the book stays in the list', async () => {
    offline.add(path('02.mp3'))
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    await vi.waitFor(() => expect(cloud.jobs.value[FOLDER]?.state).toBe('failed'))
    fs.deleteFile.mockRejectedValue(new Error('Delete failed'))
    expect(await cloud.cancel(FOLDER)).toBe(false)
    expect(cloud.jobs.value[FOLDER]?.state).toBe('failed')
    expect(queue()).toEqual([FOLDER])
  })

  it('a book that is ready keeps its files', async () => {
    const cloud = await load()
    await cloud.init()
    cloud.download(charisma)
    const waiting = localStorage.getItem('leerio_cloud_pending')!
    await vi.waitFor(() => expect(cloud.fsBooks.value[`fs:${FOLDER}`]).toBeDefined())
    // Killed before the queue knew that the book was ready
    localStorage.setItem('leerio_cloud_pending', waiting)
    const again = await load()
    await again.cancel(FOLDER)
    expect(disk.size).toBe(3)
    expect(queue()).toEqual([])
  })
})
