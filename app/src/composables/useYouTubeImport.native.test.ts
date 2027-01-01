import { beforeEach, expect, it, vi } from 'vitest'

const disk = await vi.hoisted(async () => (await import('../test/disk')).fakeDisk())
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: disk.Filesystem,
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE' },
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true }, registerPlugin: () => ({}) }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api: { youtubeStreamUrl: () => '/stream' } }))
vi.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: class {
    load = async () => {}
    writeFile = async () => {}
    exec = async () => 0
    readFile = async () => new Uint8Array([1, 2, 3])
    terminate = () => {}
  },
}))
vi.mock('@ffmpeg/util', () => ({ fetchFile: async () => new Uint8Array() }))

const { useYouTubeImport } = await import('./useYouTubeImport')
const { useFileScanner } = await import('./useFileScanner')
const { fsBooks } = useFileScanner()

async function importBook() {
  const youtube = useYouTubeImport()
  Object.assign(youtube.videoId, { value: 'v' })
  youtube.title.value = 'AC/DC'
  youtube.chapters.value = ['One', 'Two'].map((title, i) => ({ title, start: i, end: i + 1 }))
  await youtube.importFromYouTube()
  return youtube.step.value
}

beforeEach(() => {
  localStorage.clear()
  disk.clear()
  fsBooks.value = {}
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1])))
})

it('a folder that is already there keeps its files, and the new book is marked as written', async () => {
  disk.files.set('Audiobooks/AC DC/One', { size: 99, mtime: 5 })
  expect(await importBook()).toBe('done')
  expect(disk.files.get('Audiobooks/AC DC/One')).toEqual({ size: 99, mtime: 5 })
  const book = fsBooks.value['fs:AC DC (2)']!
  expect(book).toMatchObject({ title: 'AC/DC', folderPath: 'Audiobooks/AC DC (2)' })
  expect(book.tracks.map((track) => track.written)).toEqual([
    { size: 4, modified: 1000 },
    { size: 4, modified: 1000 },
  ])
})

it('chapters of a book that was not saved to the end do not stay behind', async () => {
  const write = disk.Filesystem.writeFile.getMockImplementation()!
  disk.Filesystem.writeFile.mockImplementationOnce(write).mockImplementationOnce(async (options) => {
    await write(options)
    throw new Error('No space left')
  })
  expect(await importBook()).toBe('error')
  expect(disk.files.size).toBe(0)
  expect(disk.folders.size).toBe(0)
  expect(fsBooks.value).toEqual({})
})
