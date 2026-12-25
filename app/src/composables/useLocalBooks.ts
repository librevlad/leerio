import { ref } from 'vue'
import type { LocalBook, LocalTrack } from '../types'
import { STORAGE } from '../constants/storage'
import { useLocalData } from './useLocalData'

const STORAGE_KEY = STORAGE.LOCAL_BOOKS
const DB_NAME = 'leerio_local_audio'
const DB_STORE = 'tracks'

const localBooks = ref<LocalBook[]>([])
let dbPromise: Promise<IDBDatabase> | null = null
const activeBlobUrls = new Map<string, string>()

function loadMeta(): LocalBook[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
  } catch {
    return []
  }
}

function saveMeta(books: LocalBook[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(books))
  localBooks.value = books
}

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(DB_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  dbPromise = dbPromise.catch((error) => {
    dbPromise = null
    throw error
  })
  return dbPromise
}

async function storeBlob(key: string, blob: Blob) {
  const db = await openDB()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite')
    tx.objectStore(DB_STORE).put(blob, key)
    tx.oncomplete = () => resolve()
    // Every failure ends in an abort, and only then the transaction knows its reason (a full storage)
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'))
  })
}

async function getBlob(key: string): Promise<Blob | undefined> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly')
    const req = tx.objectStore(DB_STORE).get(key)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function deleteBlobs(prefix: string) {
  const db = await openDB()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite')
    const store = tx.objectStore(DB_STORE)
    const req = store.getAllKeys()
    req.onsuccess = () => {
      for (const key of req.result) {
        if (String(key).startsWith(prefix)) store.delete(key)
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'))
  })
}

/** A book known from a restored backup gets its bookmarks and notes back once its files are added again */
async function idFor(title: string, author: string): Promise<string> {
  const here = new Set(loadMeta().map((book) => book.id))
  const known = (await useLocalData().getKnownBooks()).find(
    (book) => book.id.startsWith('lb:') && !here.has(book.id) && book.title === title && book.author === author,
  )
  return known?.id ?? `lb:${crypto.randomUUID()}`
}

const PROBE_TIMEOUT_MS = 10_000

/** Seconds, 0 when the length stays unknown, null when the file does not play at all */
function probeAudio(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = new Audio()
    const url = URL.createObjectURL(file)
    const done = (duration: number | null) => {
      clearTimeout(timeout)
      resolve(duration)
      URL.revokeObjectURL(url)
    }
    const timeout = setTimeout(() => done(0), PROBE_TIMEOUT_MS)
    audio.addEventListener('loadedmetadata', () => done(isFinite(audio.duration) ? audio.duration : 0), { once: true })
    audio.addEventListener('error', () => done(null), { once: true })
    audio.src = url
  })
}

/** Some of the files are damaged or are not audio */
export class UnplayableFilesError extends Error {
  readonly names: string[]
  constructor(names: string[]) {
    super(`Unplayable files: ${names.join(', ')}`)
    this.names = names
  }
}

const isStorageFull = (error: unknown) =>
  ['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'].includes((error as { name?: string } | null)?.name ?? '')

type Translate = (key: string, params: Record<string, unknown>) => string

/** Why a device book could not be saved, in the listener's words; `otherwise` is the message for the rest */
export function saveErrorText(error: unknown, t: Translate, otherwise: string): string {
  if (error instanceof UnplayableFilesError) return t('upload.errUnplayable', { files: error.names.join(', ') })
  return t(isStorageFull(error) ? 'upload.errStorageFull' : otherwise, {})
}

export interface LocalBookChanges {
  /** Empty: the book goes without a cover */
  coverDataUrl?: string
  /** `order[new] = old` */
  order?: number[]
}

export function useLocalBooks() {
  // Init on first call
  if (!localBooks.value.length) {
    localBooks.value = loadMeta()
  }

  async function addLocalBook(
    files: File[],
    meta: { title: string; author: string; coverDataUrl?: string },
  ): Promise<LocalBook> {
    const id = await idFor(meta.title, meta.author)
    const tracks: LocalTrack[] = []

    if (!files.length) throw new Error('No audio files selected')
    const durations: (number | null)[] = []
    for (const file of files) durations.push(await probeAudio(file))
    const unplayable = files.filter((_, i) => durations[i] === null)
    if (unplayable.length) throw new UnplayableFilesError(unplayable.map((file) => file.name))
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        if (!file) continue
        const blobKey = `${id}/${i}`
        await storeBlob(blobKey, file)
        tracks.push({
          index: i,
          filename: file.name,
          path: blobKey,
          duration: durations[i] ?? 0,
        })
      }

      const book: LocalBook = {
        id,
        title: meta.title,
        author: meta.author,
        tracks,
        coverDataUrl: meta.coverDataUrl,
        addedAt: new Date().toISOString(),
      }

      const all = [...loadMeta(), book]
      saveMeta(all)
      return book
    } catch (error) {
      await deleteBlobs(`${id}/`).catch(() => {})
      throw error
    }
  }

  async function editLocalBook(
    id: string,
    title: string,
    author: string,
    { coverDataUrl, order }: LocalBookChanges = {},
  ): Promise<void> {
    const undo = order && (await useLocalData().moveChapters(id, order))
    try {
      saveMeta(
        loadMeta().map((b) => {
          if (b.id !== id) return b
          const next = { ...b, title, author }
          if (coverDataUrl !== undefined) next.coverDataUrl = coverDataUrl || undefined
          // The audio stays where it is stored: `path` keeps leading to it
          if (order) next.tracks = order.map((from, index) => ({ ...b.tracks[from]!, index }))
          return next
        }),
      )
    } catch (error) {
      await undo?.()
      throw error
    }
  }

  /** `cloudId`: the copy of the book on the server */
  function linkToCloud(id: string, cloudId: string) {
    saveMeta(loadMeta().map((b) => (b.id === id ? { ...b, cloudId } : b)))
  }

  async function removeLocalBook(id: string) {
    const all = loadMeta().filter((b) => b.id !== id)
    saveMeta(all)
    await deleteBlobs(`${id}/`)
    for (const [key, url] of activeBlobUrls) {
      if (key.startsWith(`${id}/`)) {
        URL.revokeObjectURL(url)
        activeBlobUrls.delete(key)
      }
    }
  }

  function getLocalBook(id: string): LocalBook | undefined {
    return loadMeta().find((b) => b.id === id)
  }

  async function getLocalAudioUrl(bookId: string, trackIndex: number): Promise<string | null> {
    const key = getLocalBook(bookId)?.tracks[trackIndex]?.path
    if (!key) return null
    const existing = activeBlobUrls.get(key)
    if (existing) return existing

    const blob = await getBlob(key)
    if (!blob) return null

    const url = URL.createObjectURL(blob)
    activeBlobUrls.set(key, url)
    return url
  }

  function revokeAudioUrls(keepKeys?: Set<string>) {
    for (const [key, url] of activeBlobUrls) {
      if (!keepKeys || !keepKeys.has(key)) {
        URL.revokeObjectURL(url)
        activeBlobUrls.delete(key)
      }
    }
  }

  function totalSize(): number {
    // rough estimate from metadata
    return localBooks.value.reduce(
      (sum, b) => sum + b.tracks.reduce((s, t) => s + t.duration * 16000, 0), // ~128kbps estimate
      0,
    )
  }

  return {
    localBooks,
    addLocalBook,
    editLocalBook,
    linkToCloud,
    removeLocalBook,
    getLocalBook,
    getLocalAudioUrl,
    revokeAudioUrls,
    totalSize,
  }
}
