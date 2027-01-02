/** Chapters of a book of the server are changed on another device: what this phone has follows its files */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'
import { marksIn } from '../utils/places'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    isPluginAvailable: () => false,
    getPlatform: () => 'android',
    convertFileSrc: (uri: string) => uri,
  },
  registerPlugin: () => ({ addListener: vi.fn(async () => ({ remove: vi.fn() })) }),
}))
vi.mock('@jofr/capacitor-media-session', () => ({
  MediaSession: new Proxy({}, { get: () => vi.fn(async () => {}) }),
}))
const disk = vi.hoisted(() => new Map<string, string>())
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' },
  Filesystem: {
    mkdir: async () => {},
    writeFile: async ({ path, data }: { path: string; data: string }) => void disk.set(path, data),
    readFile: async ({ path }: { path: string }) => {
      if (!disk.has(path)) throw new Error('no file')
      return { data: disk.get(path) }
    },
    deleteFile: async ({ path }: { path: string }) => void disk.delete(path),
    getUri: async ({ path }: { path: string }) => ({ uri: path }),
    downloadFile: async ({ url, path }: { url: string; path: string }) => void disk.set(path, url),
  },
}))
vi.mock('../utils/serverNumbers', async (actual) => ({
  ...(await actual<typeof import('../utils/serverNumbers')>()),
  byNumbersOfHere: (ask: () => unknown) => ask(),
}))
const network = vi.hoisted(() => ({ isOnline: { value: true } }))
vi.mock('./useNetwork', () => ({ useNetwork: () => network, onReconnectPermanent: () => {} }))
const user = { value: { user_id: 'me' } }
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: { value: true }, user }) }))
const sayError = vi.hoisted(() => vi.fn())
vi.mock('./useToast', () => ({ useToast: () => ({ add: vi.fn(), remove: vi.fn(), error: sayError }) }))

const ID = 'ub:me:kobzar'
const book = { id: ID, title: 'Кобзар', author: 'Шевченко', has_cover: false } as Book

// ── The server ──
/** Files, and the order with the names the listener chose */
let files: string[]
let chosen: [path: string, filename: string][]
let place: Record<string, unknown> | undefined
const change = (...chapters: string[]) => {
  files = files.filter((file) => chapters.includes(file))
  chosen = chapters.map((path) => [path, path])
}
const answer = (body: unknown) => new Response(JSON.stringify(body))
const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
  if (!network.isOnline.value) throw new TypeError('Failed to fetch')
  if (url.endsWith('/user/books/kobzar/tracks')) {
    const tracks = files.map((path, index) => ({ index, path, filename: path, duration: 1000, size_bytes: 10 }))
    const chapters = chosen.map(([path, filename]) => ({ track: files.indexOf(path), filename }))
    return answer({ book_id: ID, count: files.length, tracks, chapters })
  }
  if (!url.endsWith('/playback')) return answer({})
  if (options?.method === 'PUT') place = JSON.parse(options.body as string) as Record<string, unknown>
  if (!place) return answer({ track_index: 0, position: 0, filename: '', updated: null })
  const chapter = chosen.findIndex(([path]) => path === place!.filename)
  return answer({ former: null, ...place, track_index: files.indexOf(place.filename as string), chapter })
})
vi.stubGlobal('fetch', fetchMock)
vi.stubGlobal(
  'MediaMetadata',
  class {
    constructor(init: object) {
      Object.assign(this, init)
    }
  },
)

// ── The phone ──
class Sound extends EventTarget {
  src = ''
  paused = true
  currentTime = 0
  duration = 1000
  volume = 1
  playbackRate = 1
  defaultPlaybackRate = 1
  error = null
  load() {
    this.currentTime = 0
    queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')))
  }
  async play() {
    this.paused = false
    for (const event of ['play', 'playing']) this.dispatchEvent(new Event(event))
  }
  pause() {
    this.paused = true
  }
}
let sound: Sound
vi.stubGlobal('Audio', function () {
  return (sound = new Sound())
})

async function openApp() {
  vi.resetModules()
  const { usePlayer, readChapters, savedPosition } = await import('./usePlayer')
  const { useLocalData } = await import('./useLocalData')
  const { useDownloads } = await import('./useDownloads')
  await useDownloads().init()
  return { player: usePlayer(), readChapters, savedPosition, local: useLocalData(), downloads: useDownloads() }
}
type App = Awaited<ReturnType<typeof openApp>>

async function listen({ player }: App, chapter: number, second: number) {
  await player.loadBook(book, chapter)
  await flushPromises()
  player.seek(second)
  await flushPromises()
}
const playing = ({ player }: App) => [player.currentTrackIndex.value, player.currentTrack.value?.filename]
/** The numbers of the chapters here, and the notes */
const marks = async ({ local }: App) => {
  const chapterOf = marksIn((await local.getTrackMeta(ID))!)
  return (await local.getBookmarks(ID)).map((mark) => [chapterOf(mark), mark.note])
}
const mark = ({ local }: App, track: number, note: string) => local.addBookmark(ID, { track, time: 5, note, ts: '' })

beforeEach(() => {
  clearAll()
  localStorage.clear()
  localStorage.setItem('leerio_data_owner', 'me')
  disk.clear()
  sayError.mockClear()
  network.isOnline.value = true
  files = ['01. a.mp3', '02. b.mp3', '03. c.mp3']
  chosen = files.map((path) => [path, path])
  place = undefined
})

describe('chapters of a book of the server', () => {
  it('moved elsewhere: the place, the bookmarks and the sound on the phone stay with their chapter', async () => {
    let app = await openApp()
    await app.downloads.downloadBook(book, await app.readChapters(ID))
    await listen(app, 1, 700)
    await mark(app, 1, 'of b')
    await mark(app, 2, 'of c')
    app.player.closePlayer()

    change('03. c.mp3', '01. a.mp3', '02. b.mp3')
    app = await openApp()
    await app.player.loadBook(book)
    await flushPromises()
    expect(playing(app)).toEqual([2, '02. b.mp3'])
    expect(sound.currentTime).toBe(700)
    expect(disk.get(sound.src)).toContain('file=02.%20b.mp3')
    expect(await marks(app)).toEqual([
      [2, 'of b'],
      [0, 'of c'],
    ])
    expect(app.downloads.isBookDownloaded(ID)).toBe(true)

    // And again without a connection
    network.isOnline.value = false
    app = await openApp()
    await app.player.loadBook(book)
    await flushPromises()
    expect(playing(app)).toEqual([2, '02. b.mp3'])
    expect(disk.get(sound.src)).toContain('file=02.%20b.mp3')
    expect(sound.currentTime).toBe(700)
  })

  it('the screen is locked while a book with chapters moved elsewhere opens: the place stays with its file', async () => {
    let app = await openApp()
    await app.readChapters(ID)
    await listen(app, 1, 700)
    app.player.closePlayer()
    place = undefined
    change('03. c.mp3', '01. a.mp3', '02. b.mp3')
    app = await openApp()
    const ask = fetchMock.getMockImplementation()!
    let goOn = () => {}
    fetchMock.mockImplementation(async (url, options) => {
      if (url.endsWith('/playback') && !options?.method) await new Promise<void>((resolve) => (goOn = resolve))
      return ask(url, options)
    })
    void app.player.loadBook(book)
    await flushPromises()
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const kept = JSON.parse(localStorage.getItem(`leerio_pos_${ID}`)!)
    fetchMock.mockImplementation(ask)
    goOn()
    await flushPromises()
    expect(kept).toMatchObject({ track_index: 2, position: 700, filename: '02. b.mp3' })
    expect(playing(app)).toEqual([2, '02. b.mp3'])
  })

  it('moved while one plays: it plays on under its new number', async () => {
    const app = await openApp()
    await listen(app, 1, 700)
    const { src } = sound
    change('02. b.mp3', '03. c.mp3', '01. a.mp3')
    chosen[0]![1] = 'Пролог.mp3'
    await app.readChapters(ID)
    expect(playing(app)).toEqual([0, 'Пролог.mp3'])
    expect([sound.src, sound.paused, sound.currentTime]).toEqual([src, false, 700])
    app.player.nextTrack()
    await flushPromises()
    expect(sound.src).toContain('file=03.%20c.mp3')
  })

  it('deleted elsewhere: its sound and bookmarks go, the place goes to the one that followed', async () => {
    let app = await openApp()
    await app.downloads.downloadBook(book, await app.readChapters(ID))
    await listen(app, 1, 700)
    await mark(app, 1, 'of b')
    await mark(app, 2, 'of c')
    change('01. a.mp3', '03. c.mp3')
    await app.readChapters(ID)
    expect(app.player.currentBook.value).toBeNull()
    expect(app.savedPosition(ID)).toMatchObject({ trackIndex: 1, seekPos: 0 })
    expect(await marks(app)).toEqual([[1, 'of c']])
    const sounds = () => [...disk.entries()].filter(([path]) => path.endsWith('.mp3'))
    expect(sounds()).toHaveLength(2)
    place = undefined

    app = await openApp()
    await app.player.loadBook(book)
    await flushPromises()
    expect(playing(app)).toEqual([1, '03. c.mp3'])
    expect(disk.get(sound.src)).toContain('file=03.%20c.mp3')
  })

  it('a bookmark made here knows its file, whatever the chapters are on another phone', async () => {
    const app = await openApp()
    await listen(app, 1, 700)
    const { useBookmarkHere } = await import('./useBookmarkHere')
    const { createApp } = await import('vue')
    const { default: i18n } = await import('../i18n')
    let here!: ReturnType<typeof useBookmarkHere>
    const screen = createApp({ setup: () => ((here = useBookmarkHere()), () => null) }).use(i18n)
    screen.mount(document.createElement('div'))
    await here.addHere()
    await flushPromises()
    expect(await app.local.getBookmarks(ID)).toMatchObject([{ track: 1, filename: '02. b.mp3' }])
    change('03. c.mp3', '02. b.mp3', '01. a.mp3')
    chosen[1]![1] = 'Дорога.mp3'
    chosen.push(chosen.shift()!)
    await app.readChapters(ID)
    await flushPromises()
    expect(here.bookmarks.value.map(here.chapterOf.value)).toEqual([0])
    screen.unmount()
  })

  it('a new chapter is downloaded beside the moved ones and replaces none', async () => {
    const app = await openApp()
    await app.downloads.downloadBook(book, await app.readChapters(ID))
    files.push('04. d.mp3')
    chosen = ['04. d.mp3', '03. c.mp3', '02. b.mp3', '01. a.mp3'].map((path) => [path, path])
    const chapters = await app.readChapters(ID)
    expect(app.downloads.downloadedPart(ID)).toEqual({ tracks: 3, total: 4 })
    await app.downloads.downloadBook(book, chapters)
    const sounds = await Promise.all(chapters.map(({ index }) => app.downloads.getLocalAudioUrl(ID, index)))
    expect(sounds.map((path) => decodeURIComponent(disk.get(path!)!).split('file=')[1])).toEqual(chosen.map(([p]) => p))
  })

  it('downloaded by an earlier version: the files are told by their names', async () => {
    const tracks = files.map((filename, index) => ({ index, filename, size: 10 }))
    const meta = { bookId: ID, title: '', author: '', category: '', tracks, totalSize: 30, downloadedAt: '' }
    disk.set('leerio/downloads.json', JSON.stringify({ books: { [ID]: meta } }))
    const app = await openApp()
    change('03. c.mp3', '01. a.mp3', '02. b.mp3')
    await app.readChapters(ID)
    expect(await app.downloads.getLocalAudioUrl(ID, 0)).toMatch(/track_002\.mp3$/)
    expect(await app.downloads.getLocalAudioUrl(ID, 1)).toMatch(/track_000\.mp3$/)
  })

  it('a place in the new order is not moved twice', async () => {
    const app = await openApp()
    await app.readChapters(ID)
    change('03. c.mp3', '01. a.mp3', '02. b.mp3')
    place = { filename: '03. c.mp3', position: 50, updated: '2026-12-25T10:00:00+00:00', by: 'another' }
    const { takeRemotePosition } = await import('./usePlayer')
    await takeRemotePosition(ID)
    await app.readChapters(ID)
    expect(app.savedPosition(ID)).toMatchObject({ trackIndex: 0, seekPos: 50 })
  })

  it('the player says that the chapter is not here: reading the list on the page of the book does not close it', async () => {
    let app = await openApp()
    await app.readChapters(ID)
    const far = { track_index: 3, position: 50, filename: '04. d.mp3', updated: '2026-12-25T10:00:00Z', by: 'me' }
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(far))
    network.isOnline.value = false
    app = await openApp()
    await app.player.loadBook(book)
    await flushPromises()
    expect(app.player.chapterMissing.value).toBe('04. d')
    network.isOnline.value = true
    change('03. c.mp3', '01. a.mp3', '02. b.mp3')
    await app.readChapters(ID)
    expect([app.player.currentBook.value?.id, app.player.chapterMissing.value]).toEqual([ID, '04. d'])
    expect(app.player.tracks.value.map(({ filename }) => filename)).toEqual(['03. c.mp3', '01. a.mp3', '02. b.mp3'])
  })

  it('without a connection, a place in a chapter this phone does not know starts no other one', async () => {
    let app = await openApp()
    await app.readChapters(ID)
    files.push('04. d.mp3')
    chosen = ['04. d.mp3', '01. a.mp3', '02. b.mp3', '03. c.mp3'].map((path) => [path, path])
    place = { filename: '04. d.mp3', position: 50, updated: '2026-12-25T10:00:00+00:00', by: 'another' }
    await (await import('./usePlayer')).takeRemotePosition(ID)
    network.isOnline.value = false
    app = await openApp()
    await app.player.loadBook(book)
    await flushPromises()
    expect(app.player.chapterMissing.value).toBe('04. d')
    await app.player.playTrack(1)
    await flushPromises()
    expect(playing(app)).toEqual([1, '02. b.mp3'])
  })
})
