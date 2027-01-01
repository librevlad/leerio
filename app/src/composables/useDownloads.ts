import { ref, computed } from 'vue'
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { api, audioUrl, coverUrl, userBookCoverUrl } from '../api'
import type { Book, Track } from '../types'
import { isUploadedBook, movedBooks, type KnownBook } from '../utils/bookNumbers'
import { ownNames } from '../utils/places'
import { sessionAccount } from '../utils/sessionAccount'
import { onCatalog, useLocalData } from './useLocalData'

// ── Types ──────────────────────────────────────────────────────────────────

interface DownloadedTrack {
  index: number
  filename: string
  size: number
  /** The file on the server, of the listener's own book */
  path?: string
  /** The file on the phone, if it is not the one of the number: the chapter was moved */
  file?: string
}

interface BookMeta {
  bookId: string
  title: string
  author: string
  category: string
  tracks: DownloadedTrack[]
  /** How many tracks the book has. Missing in records of earlier versions, which kept only whole books */
  totalTracks?: number
  totalSize: number
  downloadedAt: string
  /** Whose personal book it is; null for a book of the catalog. Missing in records of earlier versions */
  owner?: string | null
  /** The cover is on the phone too */
  cover?: true
  /** The book's name on any server. Missing in records of earlier versions */
  folder?: string
  key?: string
  /** Where the files are, if not under the book's number: it was another one when they came */
  dir?: string
}

interface DownloadsMeta {
  books: Record<string, BookMeta>
}

interface DownloadProgress {
  currentTrack: number
  totalTracks: number
  bytesDownloaded: number
  bytesTotal: number
}

// ── Constants ──────────────────────────────────────────────────────────────

const META_PATH = 'leerio/downloads.json'
const BOOKS_DIR = 'leerio/books'

// ── Singleton state ────────────────────────────────────────────────────────

const isNative = ref(Capacitor.isNativePlatform())
const meta = ref<DownloadsMeta>({ books: {} })
const downloading = ref<Record<string, DownloadProgress>>({})
const jobs = new Map<string, { cancelled: boolean; tracks: Track[] }>()
/** Being written now, by abandoned downloads too */
const writing = new Set<string>()
let loaded: Promise<void> = Promise.resolve()

// ── Helpers ────────────────────────────────────────────────────────────────

function trackFileName(index: number): string {
  return `track_${String(index).padStart(3, '0')}.mp3`
}

const fileOf = ({ index, file }: Pick<DownloadedTrack, 'index' | 'file'>) => file ?? trackFileName(index)
/** As it is written down: only when it says something */
const fileFor = (index: number, file: string) => (file === trackFileName(index) ? undefined : file)

const dirOf = ({ bookId, dir = bookId }: Pick<BookMeta, 'bookId' | 'dir'>) => `${BOOKS_DIR}/${dir}`

/** The folder named by the number may be taken by a book that had it on another server */
function freeDir(bookId: string): string | undefined {
  const taken = new Set(Object.values(meta.value.books).map((book) => book.dir ?? book.bookId))
  if (!taken.has(bookId)) return undefined
  let n = 2
  while (taken.has(`${bookId}-${n}`)) n++
  return `${bookId}-${n}`
}

async function saveMeta(): Promise<void> {
  await Filesystem.writeFile({
    path: META_PATH,
    data: JSON.stringify(meta.value, null, 2),
    directory: Directory.Data,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    encoding: 'utf8' as any,
  })
}

async function loadMeta(): Promise<void> {
  try {
    const result = await Filesystem.readFile({
      path: META_PATH,
      directory: Directory.Data,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      encoding: 'utf8' as any,
    })
    const data = typeof result.data === 'string' ? result.data : ''
    meta.value = JSON.parse(data) as DownloadsMeta
  } catch {
    meta.value = { books: {} }
  }
}

// ── Init ───────────────────────────────────────────────────────────────────

async function init(): Promise<void> {
  isNative.value = Capacitor.isNativePlatform()
  if (!isNative.value) return

  loaded = loadMeta()
  await loaded
  await Promise.all(Object.keys(meta.value.books).map((id) => showCover(id).catch(() => {})))
  void addMissingCovers()
  await settleOwners().catch((e) => console.warn('[downloads] owners not known yet:', e))
}

/** Finds out whose the books downloaded by earlier versions are; until then they are not shown */
async function settleOwners(): Promise<void> {
  const settle = async (books: { id: string }[], owner: string | null) => {
    const ids = new Set(books.map((book) => String(book.id)))
    const found = Object.values(meta.value.books).filter((b) => ownerOf(b) === undefined && ids.has(b.bookId))
    for (const book of found) book.owner = owner
    if (found.length) await saveMeta()
  }
  const unknown = () => Object.values(meta.value.books).some((book) => ownerOf(book) === undefined)
  if (unknown()) await settle(await api.getBooks({ sort: 'title' }).catch(() => useLocalData().getBooks()), null)
  if (unknown()) await settle(await api.getUserBooks(), sessionAccount() ?? '')
}

/** Another server may know the books by other numbers: the sound stays with its book */
async function followCatalog(known: Map<string, KnownBook>, catalog: KnownBook[], another: boolean): Promise<void> {
  if (!isNative.value) return
  await loaded
  const unnamed = Object.values(meta.value.books).filter((book) => {
    const met = known.get(book.bookId)
    return met && ((met.folder && !book.folder) || (met.key && !book.key))
  })
  for (const book of unnamed) {
    const { folder, key } = known.get(book.bookId)!
    Object.assign(book, { folder, key })
  }
  const books = Object.values(meta.value.books)
  const names = books.map(({ bookId: id, folder = '', category, title, author, key }) => {
    return { id, folder, category, title, author, key }
  })
  // The others count too: one of them may look the same
  const all = movedBooks(
    [...new Map([...names.map((name) => [name.id, name] as const), ...known]).values()],
    catalog,
    another,
  )
  const moved = new Map([...all].filter(([id]) => id in meta.value.books))
  if (moved.size) {
    for (const id of moved.keys()) abandonDownload(id)
    const next = books.map((book) => {
      const { bookId: was, dir = was } = book
      const bookId = moved.get(was) ?? was
      return { ...book, bookId, dir: dir === bookId ? undefined : dir }
    })
    meta.value.books = Object.fromEntries(next.map((book) => [book.bookId, book]))
    covers.value = {}
    await Promise.all(next.map(({ bookId }) => showCover(bookId).catch(() => {})))
  }
  if (moved.size || unnamed.length) await saveMeta()
}
onCatalog(followCatalog)

// ── Covers ─────────────────────────────────────────────────────────────────

/** Addresses of the covers on the phone */
const covers = ref<Record<string, string>>({})
const coverFile = (book: BookMeta) => ({ path: `${dirOf(book)}/cover.jpg`, directory: Directory.Data })
const coverOf = (bookId: string): string | undefined => covers.value[bookId]

async function showCover(bookId: string): Promise<void> {
  const book = meta.value.books[bookId]
  if (!book?.cover) return
  const { uri } = await Filesystem.getUri(coverFile(book))
  covers.value[bookId] = Capacitor.convertFileSrc(uri)
}

/** Without it the book plays all the same */
async function keepCover(bookId: string): Promise<void> {
  const url = bookId.startsWith('ub:') ? userBookCoverUrl(bookId.split(':')[2] ?? '') : coverUrl(bookId)
  const saved = meta.value.books[bookId]
  if (!saved) return
  try {
    await Filesystem.downloadFile({ url, ...coverFile(saved) })
    const book = meta.value.books[bookId]
    if (!book) return // deleted meanwhile
    book.cover = true
    await saveMeta()
    await showCover(bookId)
  } catch {
    /* the next start tries again */
  }
}

/** Books downloaded by earlier versions came without covers, and a connection may break before one is there */
async function addMissingCovers(): Promise<void> {
  const missing = Object.values(meta.value.books).filter((book) => !book.cover)
  if (!missing.length) return
  const known = await useLocalData()
    .getKnownBooks()
    .catch(() => [])
  const withCover = new Set(known.filter((book) => book.has_cover).map((book) => book.id))
  for (const { bookId } of missing) if (withCover.has(bookId)) await keepCover(bookId)
}

// ── Download book ──────────────────────────────────────────────────────────

/**
 * Download the tracks that are not on the phone yet. What is finished is recorded track by track, so a
 * lost connection, a cancel or a killed app leaves a part that plays offline and can be continued.
 * Resolves to false when the download broke off by itself.
 */
async function downloadBook(book: Book, trackList: Track[]): Promise<boolean> {
  if (!isNative.value || jobs.has(book.id)) return true
  const job = { cancelled: false, tracks: trackList }
  // Whoever started it, not whoever is here when it ends
  const owner = sessionAccount() ?? ''
  jobs.set(book.id, job)

  const { dir } = meta.value.books[book.id] ?? { dir: freeDir(book.id) }
  const bookDir = dirOf({ bookId: book.id, dir })
  const known = new Set(trackList.map((track) => track.index))
  const done = (meta.value.books[book.id]?.tracks ?? []).filter((track) => known.has(track.index))
  const bytesTotal = trackList.reduce((sum, track) => sum + (track.size_bytes || 0), 0)
  const showProgress = () => {
    downloading.value[book.id] = {
      currentTrack: done.length,
      totalTracks: trackList.length,
      bytesDownloaded: done.reduce((sum, track) => sum + track.size, 0),
      bytesTotal,
    }
  }
  showProgress()

  try {
    // The track list lets an unfinished book open without a network
    await useLocalData()
      .setTrackMeta(book.id, trackList)
      .catch(() => {})
    await Filesystem.mkdir({
      path: bookDir,
      directory: Directory.Data,
      recursive: true,
    }).catch(() => {
      /* already there */
    })

    const have = new Set(done.map((track) => track.index))
    for (const track of trackList) {
      if (have.has(track.index)) continue
      if (job.cancelled) break

      // A chapter that was moved may have the file of this number
      const taken = new Set(done.map(fileOf))
      let number = track.index
      while (taken.has(trackFileName(number)) || writing.has(`${bookDir}/${trackFileName(number)}`)) number++
      const file = trackFileName(number)
      const path = `${bookDir}/${file}`
      writing.add(path)
      try {
        // Straight to disk: the audio never passes through the WebView's memory
        const url = audioUrl(book.id, track.index, track.path)
        await Filesystem.downloadFile({ url, path, directory: Directory.Data })
      } finally {
        writing.delete(path)
      }
      if (jobs.get(book.id) !== job) return true // deleted or given other chapters meanwhile

      done.push({
        index: track.index,
        filename: track.filename,
        size: track.size_bytes || 0,
        file: fileFor(track.index, file),
        ...(isUploadedBook(book.id) && { path: track.path }),
      })
      done.sort((a, b) => a.index - b.index)
      meta.value.books[book.id] = {
        ...(meta.value.books[book.id]?.cover && { cover: true }),
        bookId: book.id,
        title: book.title,
        author: book.author,
        category: book.category,
        tracks: [...done],
        totalTracks: trackList.length,
        totalSize: done.reduce((sum, saved) => sum + saved.size, 0),
        downloadedAt: new Date().toISOString(),
        owner: book.is_owned ? owner : null,
        folder: book.folder,
        dir,
      }
      await saveMeta()
      showProgress()
    }
    if (book.has_cover && meta.value.books[book.id] && !meta.value.books[book.id]!.cover) await keepCover(book.id)
    return true
  } catch (e) {
    console.warn('[downloads] broke off:', e)
    return job.cancelled
  } finally {
    if (jobs.get(book.id) === job) {
      jobs.delete(book.id)
      delete downloading.value[book.id]
    }
  }
}

function cancelDownload(bookId: string): void {
  const job = jobs.get(bookId)
  if (job) job.cancelled = true
}

/** Forget a download that is still running: whatever it brings later is not recorded */
function abandonDownload(bookId: string): void {
  cancelDownload(bookId)
  jobs.delete(bookId)
  delete downloading.value[bookId]
}

// ── A book of the server has changed ───────────────────────────────────────

/** The chapters were moved, renamed or deleted: each file here stays with its own */
async function followChapters(bookId: string, chapters: Track[]): Promise<void> {
  if (!isNative.value) return
  await loaded
  const names = ownNames(chapters)
  const job = jobs.get(bookId)
  if (job && ownNames(job.tracks).join('/') !== names.join('/')) abandonDownload(bookId)
  const book = meta.value.books[bookId]
  if (!book) return
  const here = new Map(ownNames(book.tracks).map((name, i) => [name, book.tracks[i]!]))
  const tracks = chapters.flatMap(({ filename, path }, index): DownloadedTrack[] => {
    const track = here.get(names[index]!)
    return track ? [{ index, filename, path, size: track.size, file: fileFor(index, fileOf(track)) }] : []
  })
  if (book.totalTracks === chapters.length && JSON.stringify(tracks) === JSON.stringify(book.tracks)) return
  meta.value.books[bookId] = {
    ...book,
    tracks,
    totalTracks: chapters.length,
    totalSize: tracks.reduce((sum, track) => sum + track.size, 0),
  }
  await saveMeta()
  const kept = new Set(tracks.map(fileOf))
  for (const file of book.tracks.map(fileOf).filter((file) => !kept.has(file))) {
    await Filesystem.deleteFile({ path: `${dirOf(book)}/${file}`, directory: Directory.Data }).catch(() => {})
  }
}

/** `hasCover`: the picture is another one now */
async function changeBook(bookId: string, title: string, author: string, hasCover?: boolean): Promise<void> {
  const book = meta.value.books[bookId]
  if (!book) return
  Object.assign(book, { title, author })
  if (hasCover !== undefined) {
    delete book.cover
    delete covers.value[bookId]
  }
  await saveMeta()
  if (!hasCover) return
  await keepCover(bookId)
  // The address is the one the former picture had
  if (covers.value[bookId]) covers.value[bookId] += `?${Date.now()}`
}

// ── Delete book ────────────────────────────────────────────────────────────

async function deleteBook(bookId: string): Promise<void> {
  abandonDownload(bookId)
  try {
    await Filesystem.rmdir({
      path: dirOf(meta.value.books[bookId] ?? { bookId }),
      directory: Directory.Data,
      recursive: true,
    })
  } catch {
    /* ignore */
  }
  delete meta.value.books[bookId]
  delete covers.value[bookId]
  await saveMeta()
}

async function deleteAllBooks(): Promise<void> {
  for (const book of Object.values(meta.value.books)) {
    abandonDownload(book.bookId)
    try {
      await Filesystem.rmdir({
        path: dirOf(book),
        directory: Directory.Data,
        recursive: true,
      })
    } catch {
      /* ignore */
    }
  }
  meta.value = { books: {} }
  covers.value = {}
  await saveMeta()
}

// ── Get local audio URL ────────────────────────────────────────────────────

async function getLocalAudioUrl(bookId: string, trackIndex: number): Promise<string | null> {
  if (!isNative.value) return null
  const book = meta.value.books[bookId]
  if (!book) return null
  const track = book.tracks.find(({ index }) => index === trackIndex) ?? { index: trackIndex }

  try {
    const result = await Filesystem.getUri({
      path: `${dirOf(book)}/${fileOf(track)}`,
      directory: Directory.Data,
    })
    return Capacitor.convertFileSrc(result.uri)
  } catch {
    return null
  }
}

// ── Query helpers ──────────────────────────────────────────────────────────

function downloadedPart(bookId: string): { tracks: number; total: number } | null {
  const book = meta.value.books[bookId]
  return book ? { tracks: book.tracks.length, total: book.totalTracks ?? book.tracks.length } : null
}

/** The whole book is on the phone */
function isBookDownloaded(bookId: string): boolean {
  const part = downloadedPart(bookId)
  return !!part && part.tracks >= part.total
}

function isBookDownloading(bookId: string): boolean {
  return !!downloading.value[bookId]
}

function bookDownloadProgress(bookId: string): DownloadProgress | null {
  return downloading.value[bookId] ?? null
}

function isTrackDownloaded(bookId: string, trackIndex: number): boolean {
  const book = meta.value.books[bookId]
  if (!book) return false
  return book.tracks.some((t) => t.index === trackIndex)
}

// ── Computed ───────────────────────────────────────────────────────────────

/** `ub:<owner>:<name>` says it by itself */
const ownerOf = (book: BookMeta) => (book.bookId.startsWith('ub:') ? book.bookId.split(':')[1] : book.owner)

const downloadedBooks = computed(() =>
  Object.values(meta.value.books).filter((book) => {
    const owner = ownerOf(book)
    return owner === null || owner === (sessionAccount() ?? '')
  }),
)

const totalDownloadedSize = computed(() => downloadedBooks.value.reduce((sum, b) => sum + b.totalSize, 0))

// ── Export ──────────────────────────────────────────────────────────────────

export function useDownloads() {
  return {
    isNative,
    meta,
    downloading,

    init,
    downloadBook,
    cancelDownload,
    followChapters,
    changeBook,
    deleteBook,
    deleteAllBooks,
    getLocalAudioUrl,
    coverOf,

    downloadedPart,
    isBookDownloaded,
    isBookDownloading,
    bookDownloadProgress,
    isTrackDownloaded,

    downloadedBooks,
    totalDownloadedSize,
  }
}
