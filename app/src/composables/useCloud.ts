/**
 * Books from the user's own bucket (Cloudflare R2 / any S3). The list is the bucket's library.json;
 * a book downloads into Audiobooks/<folder>/ and joins My Library as an fs: book — offline from then on.
 *
 * The bucket's read key sits in the app's own folder on the device, Android/data/<app>/files/cloud.json
 * ({ endpoint, bucket, accessKey, secretKey }). No file — no cloud: the menu item
 * stays hidden. APK only.
 *
 * Downloads go one book at a time; a file already on the device at its full size is not fetched again,
 * so a retry after a dropped connection picks up where it stopped.
 */
import { ref, computed } from 'vue'
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core'
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem'
import { presignGet, type S3Config } from '../utils/s3'
import { useFileScanner, cleanTitle, extractAuthor } from './useFileScanner'
import { STORAGE } from '../constants/storage'
import { deleteWritten, fileMark, removeEmptyFolders } from '../utils/writtenFiles'
import type { FileMark, FsBookMeta } from '../types'

export interface CloudFile {
  /** Object key in the bucket */
  key: string
  /** Path inside the book folder: "01.mp3", "CD1/01.mp3" */
  name: string
  size: number
  /** Optional SHA-256 from the manifest, independent of S3 multipart ETags. */
  sha256?: string
}

export interface CloudBook {
  folder: string
  files: CloudFile[]
  bytes: number
}

interface PendingBook extends CloudBook {
  /** Files written for it, by name: any other file found in its folder is the listener's own */
  written: Record<string, FileMark>
}

export interface CloudJob {
  state: 'queued' | 'downloading' | 'failed' | 'cancelling'
  /** Bytes of this book already on the device */
  done: number
  /** The bucket may not have it any more */
  book: CloudBook
}

const CONFIG_FILE = 'cloud.json'
const LIBRARY_KEY = 'library.json'
const BOOKS_DIR = 'Audiobooks'
const transfer = registerPlugin<{
  download(options: { url: string; path: string; size: number; sha256?: string }): Promise<void>
  cancel(): Promise<void>
  verify(options: { path: string; size: number; sha256: string }): Promise<{ valid: boolean }>
}>('CloudTransfer')
const supportsTransfer = () => Capacitor.isPluginAvailable?.('CloudTransfer') === true

// ── Singleton state ────────────────────────────────────────────────────

const config = ref<S3Config | null>(null)
let configLoad: Promise<void> | null = null
const books = ref<CloudBook[]>(parseLibrary(readCache()))
const loading = ref(false)
const listError = ref(false)
const durable = new Map(readPending().map((book) => [book.folder, book]))
const jobs = ref<Record<string, CloudJob>>(
  Object.fromEntries([...durable].map(([folder, book]) => [folder, { state: 'failed', done: 0, book }])),
)
const pending = new Map<string, PendingBook>()
let running = false
/** The book on its way right now: settled once nothing writes its files any more */
let transferring: Promise<void> = Promise.resolve()

function readCache(): unknown {
  try {
    return { books: JSON.parse(localStorage.getItem(STORAGE.CLOUD_BOOKS) || '[]') }
  } catch {
    return null
  }
}

function readPending(): PendingBook[] {
  try {
    const stored: PendingBook[] = JSON.parse(localStorage.getItem(STORAGE.CLOUD_PENDING) || '[]')
    return parseLibrary({ books: stored }).map((book) => ({
      ...book,
      written: stored.find(({ folder }) => folder === book.folder)?.written ?? {},
    }))
  } catch {
    return []
  }
}

function persistPending() {
  localStorage.setItem(STORAGE.CLOUD_PENDING, JSON.stringify([...durable.values()]))
}

/** A relative path that stays inside the book folder */
function isSafePath(p: unknown): p is string {
  return (
    typeof p === 'string' &&
    p !== '' &&
    !p.includes('\\') &&
    !p.includes('\u0000') &&
    !p.split('/').some((s) => s === '' || s === '.' || s === '..')
  )
}

/** library.json → books; anything malformed or pointing outside its folder is dropped */
export function parseLibrary(data: unknown): CloudBook[] {
  const list = (data as { books?: unknown } | null)?.books
  if (!Array.isArray(list)) return []
  return list
    .filter(
      (b) =>
        isSafePath(b?.folder) &&
        !b.folder.includes('/') &&
        Array.isArray(b.files) &&
        b.files.length > 0 &&
        b.files.every(
          (f: CloudFile) =>
            typeof f?.key === 'string' &&
            isSafePath(f.name) &&
            /\.(mp3|m4a|m4b|ogg|opus|flac|wav)$/i.test(f.name) &&
            Number.isSafeInteger(f.size) &&
            f.size > 0 &&
            (f.sha256 === undefined || (typeof f.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(f.sha256))),
        ) &&
        new Set(b.files.map((f: CloudFile) => f.name)).size === b.files.length,
    )
    .map((b) => ({
      folder: b.folder as string,
      files: (b.files as CloudFile[]).map(({ key, name, size, sha256 }) => ({
        key,
        name,
        size,
        ...(sha256 ? { sha256: sha256.toLowerCase() } : {}),
      })),
      bytes: (b.files as CloudFile[]).reduce((sum, f) => sum + f.size, 0),
    }))
}

/** A downloaded book, as the device scanner would see it: tracks in natural file order */
export function toFsBook(book: CloudBook, written: Record<string, FileMark> = {}): FsBookMeta {
  const folderPath = `${BOOKS_DIR}/${book.folder}`
  const files = [...book.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  return {
    id: `fs:${book.folder}`,
    title: cleanTitle(book.folder),
    author: extractAuthor(book.folder),
    folderPath,
    tracks: files.map((f, i) => ({
      index: i,
      filename: f.name.split('/').pop() || f.name,
      path: `${folderPath}/${f.name}`,
      duration: 0,
      ...(written[f.name] ? { written: written[f.name] } : {}),
    })),
    sizeBytes: book.bytes,
    synced: false,
    addedAt: new Date().toISOString(),
  }
}

async function readConfig(): Promise<S3Config | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const { data } = await Filesystem.readFile({
      path: CONFIG_FILE,
      directory: Directory.External,
      encoding: Encoding.UTF8,
    })
    // trim(): a BOM from a Windows editor is whitespace too
    const c = JSON.parse(typeof data === 'string' ? data.trim() : '') as Partial<S3Config>
    if (!c.endpoint || !c.bucket || !c.accessKey || !c.secretKey) return null
    const endpoint = new URL(c.endpoint)
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) return null
    return { endpoint: c.endpoint, bucket: c.bucket, accessKey: c.accessKey, secretKey: c.secretKey, region: c.region }
  } catch {
    return null
  }
}

function init(): Promise<void> {
  configLoad ??= readConfig().then((c) => {
    config.value = c
  })
  return configLoad
}

/** Fresh list from the bucket. Offline: the last list stays, `listError` says so */
async function refresh(): Promise<void> {
  const cfg = config.value
  if (!cfg || loading.value) return
  loading.value = true
  try {
    const res = await CapacitorHttp.get({ url: await presignGet(cfg, LIBRARY_KEY), responseType: 'json' })
    if (res.status !== 200) throw new Error(`library.json: ${res.status}`)
    books.value = parseLibrary(typeof res.data === 'string' ? JSON.parse(res.data) : res.data)
    listError.value = false
    localStorage.setItem(STORAGE.CLOUD_BOOKS, JSON.stringify(books.value))
  } catch {
    listError.value = true
  } finally {
    loading.value = false
  }
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await Filesystem.stat({ path, directory: Directory.ExternalStorage })).size
  } catch {
    return -1
  }
}

const isCancelled = (job: CloudJob) => job.state === 'cancelling'

function unlessCancelled(job: CloudJob) {
  if (isCancelled(job)) throw new Error('Cancelled')
}

async function fetchBook(cfg: S3Config, book: PendingBook, job: CloudJob): Promise<void> {
  const dir = `${BOOKS_DIR}/${book.folder}`
  const dirs = new Set(book.files.map((f) => `${dir}/${f.name}`.replace(/\/[^/]+$/, '')))
  for (const path of dirs) {
    // Throws when the folder is already there; a real failure shows up in the download below
    await Filesystem.mkdir({ path, directory: Directory.ExternalStorage, recursive: true }).catch(() => {})
  }
  job.done = 0
  for (const f of book.files) {
    unlessCancelled(job)
    const path = `${dir}/${f.name}`
    const existingSize = await sizeOf(path)
    if (f.sha256 && !supportsTransfer()) throw new Error('Content verification unavailable')
    if (existingSize === f.size && f.sha256) {
      const { valid } = await transfer.verify({ path, size: f.size, sha256: f.sha256 })
      if (!valid) throw new Error(`conflicting local content: ${f.name}`)
    }
    if (existingSize !== f.size) {
      // Never replace a user-owned file. Incomplete cloud downloads stay at a separate path.
      if (existingSize >= 0) throw new Error(`conflicting local file: ${f.name}`)
      const temporary = path + '.leerio-part'
      const url = await presignGet(cfg, f.key)
      unlessCancelled(job)
      if (supportsTransfer()) {
        // Native streaming uses a strong ETag for If-Match and verifies optional SHA-256.
        await transfer.download({ url, path, size: f.size, sha256: f.sha256 })
      } else {
        await Filesystem.downloadFile({ url, path: temporary, directory: Directory.ExternalStorage })
      }
      if ((await sizeOf(temporary)) !== f.size) throw new Error(`incomplete: ${f.name}`)
      if ((await sizeOf(path)) >= 0) throw new Error(`conflicting local file: ${f.name}`)
      unlessCancelled(job)
      await Filesystem.rename({ from: temporary, to: path, directory: Directory.ExternalStorage })
      const mark = await fileMark(path)
      if (mark) book.written[f.name] = mark
      persistPending()
      if (supportsTransfer()) {
        await Filesystem.deleteFile({ path: path + '.leerio-etag', directory: Directory.ExternalStorage }).catch(
          () => {},
        )
      }
    }
    job.done += f.size
  }
  unlessCancelled(job)
  useFileScanner().addFsBooks([toFsBook(book, book.written)])
}

async function runQueue(): Promise<void> {
  if (running) return
  running = true
  try {
    for (const [folder, book] of pending) {
      pending.delete(folder)
      const job = jobs.value[folder]
      const cfg = config.value
      if (!job || !cfg) continue
      job.state = 'downloading'
      try {
        transferring = fetchBook(cfg, book, job)
        await transferring
        durable.delete(folder)
        persistPending()
        delete jobs.value[folder]
      } catch {
        if (!isCancelled(job)) job.state = 'failed'
      }
    }
  } finally {
    running = false
  }
}

/** Queue a book (or retry a failed one); a book already queued or downloading is left alone */
function download(book: CloudBook): void {
  const job = jobs.value[book.folder]
  if (job && job.state !== 'failed') return
  const waiting = { ...book, written: durable.get(book.folder)?.written ?? {} }
  durable.set(book.folder, waiting)
  try {
    persistPending()
  } catch {
    jobs.value[book.folder] = { state: 'failed', done: 0, book }
    return
  }
  jobs.value[book.folder] = { state: 'queued', done: job?.done ?? 0, book }
  pending.set(book.folder, waiting)
  void runQueue()
}

/** What the download left on the device; files that were there before it stay, and so does a book that is ready */
async function removeLeftovers(book: PendingBook): Promise<void> {
  const folderPath = `${BOOKS_DIR}/${book.folder}`
  if (Object.values(useFileScanner().fsBooks.value).some((ready) => ready.folderPath === folderPath)) return
  const paths = book.files.map((f) => `${folderPath}/${f.name}`)
  for (const path of paths.flatMap((path) => [`${path}.leerio-part`, `${path}.leerio-etag`])) {
    await Filesystem.deleteFile({ path, directory: Directory.ExternalStorage }).catch(() => {})
  }
  const tracks = Object.entries(book.written).map(([name, written]) => ({ path: `${folderPath}/${name}`, written }))
  await deleteWritten({ folderPath, tracks })
  await removeEmptyFolders(folderPath, paths)
}

/** Takes a book out of the queue, stopping it on its way. False: its files would not go, and it stays in the list */
async function cancel(folder: string): Promise<boolean> {
  const job = jobs.value[folder]
  const book = durable.get(folder)
  if (!job || !book || isCancelled(job)) return true
  const onItsWay = job.state === 'downloading'
  job.state = 'cancelling'
  pending.delete(folder)
  if (onItsWay) {
    if (supportsTransfer()) await transfer.cancel().catch(() => {})
    await transferring.catch(() => {})
  }
  try {
    await removeLeftovers(book)
  } catch {
    job.state = 'failed'
    return false
  }
  durable.delete(folder)
  persistPending()
  delete jobs.value[folder]
  return true
}

const available = computed(() => config.value !== null)

export function useCloud() {
  return { available, books, loading, listError, jobs, init, refresh, download, cancel }
}
