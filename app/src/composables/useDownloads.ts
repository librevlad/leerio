import { ref, computed } from 'vue'
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { api, audioUrl } from '../api'
import type { Book, Track } from '../types'
import { sessionAccount } from '../utils/sessionAccount'
import { useLocalData } from './useLocalData'

// ── Types ──────────────────────────────────────────────────────────────────

interface DownloadedTrack {
  index: number
  filename: string
  size: number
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
const jobs = new Map<string, { cancelled: boolean }>()

// ── Helpers ────────────────────────────────────────────────────────────────

function trackFileName(index: number): string {
  return `track_${String(index).padStart(3, '0')}.mp3`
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

  await loadMeta()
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

// ── Download book ──────────────────────────────────────────────────────────

/**
 * Download the tracks that are not on the phone yet. What is finished is recorded track by track, so a
 * lost connection, a cancel or a killed app leaves a part that plays offline and can be continued.
 * Resolves to false when the download broke off by itself.
 */
async function downloadBook(book: Book, trackList: Track[]): Promise<boolean> {
  if (!isNative.value || jobs.has(book.id)) return true
  const job = { cancelled: false }
  // Whoever started it, not whoever is here when it ends
  const owner = sessionAccount() ?? ''
  jobs.set(book.id, job)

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
      path: `${BOOKS_DIR}/${book.id}`,
      directory: Directory.Data,
      recursive: true,
    }).catch(() => {
      /* already there */
    })

    const have = new Set(done.map((track) => track.index))
    for (const track of trackList) {
      if (have.has(track.index)) continue
      if (job.cancelled) break

      // Straight to disk: the audio never passes through the WebView's memory
      await Filesystem.downloadFile({
        url: audioUrl(book.id, track.index),
        path: `${BOOKS_DIR}/${book.id}/${trackFileName(track.index)}`,
        directory: Directory.Data,
      })
      if (jobs.get(book.id) !== job) return true // deleted meanwhile

      done.push({ index: track.index, filename: track.filename, size: track.size_bytes || 0 })
      done.sort((a, b) => a.index - b.index)
      meta.value.books[book.id] = {
        bookId: book.id,
        title: book.title,
        author: book.author,
        category: book.category,
        tracks: [...done],
        totalTracks: trackList.length,
        totalSize: done.reduce((sum, saved) => sum + saved.size, 0),
        downloadedAt: new Date().toISOString(),
        owner: book.is_owned ? owner : null,
      }
      await saveMeta()
      showProgress()
    }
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

// ── Delete book ────────────────────────────────────────────────────────────

async function deleteBook(bookId: string): Promise<void> {
  abandonDownload(bookId)
  try {
    await Filesystem.rmdir({
      path: `${BOOKS_DIR}/${bookId}`,
      directory: Directory.Data,
      recursive: true,
    })
  } catch {
    /* ignore */
  }
  delete meta.value.books[bookId]
  await saveMeta()
}

async function deleteAllBooks(): Promise<void> {
  for (const bookId of Object.keys(meta.value.books)) {
    abandonDownload(bookId)
    try {
      await Filesystem.rmdir({
        path: `${BOOKS_DIR}/${bookId}`,
        directory: Directory.Data,
        recursive: true,
      })
    } catch {
      /* ignore */
    }
  }
  meta.value = { books: {} }
  await saveMeta()
}

// ── Get local audio URL ────────────────────────────────────────────────────

async function getLocalAudioUrl(bookId: string, trackIndex: number): Promise<string | null> {
  if (!isNative.value) return null
  if (!meta.value.books[bookId]) return null

  try {
    const result = await Filesystem.getUri({
      path: `${BOOKS_DIR}/${bookId}/${trackFileName(trackIndex)}`,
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
    deleteBook,
    deleteAllBooks,
    getLocalAudioUrl,

    downloadedPart,
    isBookDownloaded,
    isBookDownloading,
    bookDownloadProgress,
    isTrackDownloaded,

    downloadedBooks,
    totalDownloadedSize,
  }
}
