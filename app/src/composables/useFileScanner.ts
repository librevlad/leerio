/**
 * Scans device storage for audiobook folders (Capacitor native only).
 *
 * Convention: each subfolder = one book. Folder name = book title.
 * Audio files inside (including nested "CD1/", "Part 2/" folders) = tracks, sorted by path.
 * An audio file lying next to those folders = a book of one track.
 *
 * Scans: /Audiobooks/, /Download/, /Music/ (ExternalStorage).
 * On web: no-op (returns empty).
 *
 * Persistent storage: localStorage "leerio_fs_books" (Record<string, FsBookMeta>).
 */
import { ref } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { STORAGE } from '../constants/storage'
import { chapterFileNames, compareFileNames, stripAudioExtension } from '../utils/audioFiles'
import { fetchCoversForBooks } from './useBookCovers'
import type { LocalBookChanges } from './useLocalBooks'
import { folderOrder } from '../utils/places'
import type { AudioEdition, FsBookMeta, FsTrack } from '../types'

const SCAN_DIRS = ['Audiobooks', 'Download', 'Music']
// "mp3" without the dot: long names truncated by some downloaders ("…где мы гmp3")
const AUDIO_EXT = /(\.(m4a|m4b|ogg|opus|flac|wav)|mp3)$/i
const MAX_DEPTH = 3 // book folder → nested part folders
const NOT_BOOK_KEYWORDS = /podcast|music|ringtone|notification|alarm|recording/i

// Native (android/.../AudioPermissionPlugin.java): READ_MEDIA_AUDIO on Android 13+
const AudioPermission = registerPlugin<{
  /** `blocked`: Android will not show its question again, only the app's settings can change the answer */
  request(): Promise<{ granted: boolean; blocked: boolean }>
  openSettings(): Promise<void>
}>('AudioPermission')

/** The files of a book are others now. `order[new] = old`, -1 for a new file */
export interface FolderChange {
  book: FsBookMeta
  order: number[]
}

// ── Singleton state ────────────────────────────────────────────────────

const fsBooks = ref<Record<string, FsBookMeta>>(loadFromStorage())
const scanning = ref(false)
const scanProgress = ref('')
/** What the last scan found in the folders of the books of the library: see useFolderChanges */
const folderChanges = ref<FolderChange[]>([])
/** The last scan had no access to files: 'ask' to ask again, 'settings' when only the settings can open it */
const accessDenied = ref<false | 'ask' | 'settings'>(false)
let scanAborted = false

function loadFromStorage(): Record<string, FsBookMeta> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE.FS_BOOKS) || '{}')
  } catch {
    return {}
  }
}

function persist() {
  localStorage.setItem(STORAGE.FS_BOOKS, JSON.stringify(fsBooks.value))
}

/** Written first, shown second: a failed write leaves the visible library as it was */
function commit(next: Record<string, FsBookMeta>) {
  localStorage.setItem(STORAGE.FS_BOOKS, JSON.stringify(next))
  fsBooks.value = next
}

// ── Public API ─────────────────────────────────────────────────────────

export function useFileScanner() {
  // Re-sync from localStorage on each call (handles tests that set localStorage after module load)
  const stored = loadFromStorage()
  for (const [id, book] of Object.entries(stored)) {
    if (!fsBooks.value[id]) {
      fsBooks.value[id] = book
    }
  }

  const isNative = Capacitor.isNativePlatform()

  async function requestAccess(): Promise<typeof accessDenied.value> {
    const { publicStorage } = await Filesystem.requestPermissions()
    if (publicStorage !== 'granted') return publicStorage === 'denied' ? 'settings' : 'ask'
    // Filesystem says "granted" on Android 13+ without asking — other apps' audio stays hidden
    const audio = await AudioPermission.request()
    if (audio.granted) return false
    return audio.blocked ? 'settings' : 'ask'
  }

  async function scan(): Promise<FsBookMeta[]> {
    if (!isNative) return []

    accessDenied.value = false
    accessDenied.value = await requestAccess().catch(() => 'ask' as const)
    if (accessDenied.value) return []

    scanAborted = false
    scanning.value = true
    scanProgress.value = ''

    const found: FsBookMeta[] = []
    const knownPaths = new Map(Object.values(fsBooks.value).map((book) => [book.folderPath, book]))
    folderChanges.value = []
    const incompleteCloud = new Set<string>()
    try {
      const pending: { folder: string }[] = JSON.parse(localStorage.getItem(STORAGE.CLOUD_PENDING) || '[]')
      for (const book of pending) incompleteCloud.add(`Audiobooks/${book.folder}`)
    } catch {
      /* A malformed queue is not a reason to erase the local library. */
    }

    try {
      for (const dir of SCAN_DIRS) {
        if (scanAborted) break
        scanProgress.value = dir
        try {
          const result = await Filesystem.readdir({
            path: dir,
            directory: Directory.ExternalStorage,
          })

          let processed = 0
          for (const entry of result.files) {
            if (scanAborted) break
            const bookPath = `${dir}/${entry.name}`
            if (incompleteCloud.has(bookPath)) continue
            const standalone = entry.type !== 'directory'
            if (standalone && !AUDIO_EXT.test(entry.name)) continue
            const existing = knownPaths.get(bookPath)

            const { tracks, sizeBytes, isWhole } = standalone
              ? {
                  tracks: [{ index: 0, filename: entry.name, path: bookPath, duration: 0 }],
                  sizeBytes: entry.size || 0,
                  isWhole: true,
                }
              : await scanFolder(bookPath)

            if (existing) {
              // A folder that could not be read whole says nothing about the files that are gone
              const change = isWhole && tracks.length ? await changeOf(existing, tracks, sizeBytes) : undefined
              if (change) folderChanges.value.push(change)
              continue
            }

            if (tracks.length > 0) {
              const legacy = `fs:${entry.name}`
              const taken = fsBooks.value[legacy] || found.some((b) => b.id === legacy)
              const id = standalone || taken ? filesystemPathId(bookPath) : legacy
              const displayName = standalone ? stripAudioExtension(entry.name) : entry.name

              found.push({
                id,
                title: cleanTitle(displayName),
                author: extractAuthor(displayName),
                folderPath: bookPath,
                tracks,
                sizeBytes,
                addedAt: new Date().toISOString(),
              })
            }

            // Yield to UI every 50 entries
            processed++
            if (processed % 50 === 0) {
              await new Promise((r) => requestAnimationFrame(r))
            }
          }
        } catch {
          // Directory doesn't exist — skip
        }
      }

      return found
    } finally {
      scanning.value = false
      scanProgress.value = ''
    }
  }

  /** What is in the folder of a book now, when that is not what the book has */
  async function folderChange(id: string): Promise<FolderChange | undefined> {
    const book = fsBooks.value[id]
    if (!isNative || !book || AUDIO_EXT.test(book.folderPath)) return undefined
    const { tracks, sizeBytes, isWhole } = await scanFolder(book.folderPath)
    return isWhole && tracks.length ? changeOf(book, tracks, sizeBytes) : undefined
  }

  async function changeOf(book: FsBookMeta, files: FsTrack[], sizeBytes: number): Promise<FolderChange | undefined> {
    const order = folderOrder(book.tracks, files)
    const isSame =
      files.length === book.tracks.length && files.every((f, i) => f.path === book.tracks[i]!.path && order[i] === i)
    if (isSame) {
      keepSizes(book, files)
      return undefined
    }
    // The phone finds "01 Road.mp3" by "01 road.mp3" too
    const there = new Set(files.map(({ path }) => foldedPath(path)))
    const gone = book.tracks.filter(({ path }) => !there.has(foldedPath(path)))
    for (const { path } of gone) if ((await folderState(path)) !== 'missing') return undefined
    const names = chapterFileNames(book.tracks.map(({ path }) => path))
    const tracks = files.map((file, index) => {
      const known = book.tracks[order[index]!]
      if (!known) return file
      const isNamed = known.filename !== names[order[index]!]
      if (known.path === file.path) {
        return { ...known, index, size: file.size, filename: isNamed ? known.filename : file.filename }
      }
      return { ...file, duration: known.duration, ...(isNamed && { filename: known.filename }) }
    })
    return { book: { ...book, tracks, sizeBytes, edition: undefined }, order }
  }

  function keepSizes(book: FsBookMeta, files: FsTrack[]) {
    if (book.tracks.every((track, i) => track.size === files[i]!.size)) return
    book.tracks.forEach((track, i) => (track.size = files[i]!.size))
    try {
      persist()
    } catch {
      /* The next scan keeps them. */
    }
  }

  function abortScan() {
    scanAborted = true
  }

  async function validateFsBooks(): Promise<void> {
    if (!isNative) return
    const toRemove: string[] = []
    for (const [id, book] of Object.entries(fsBooks.value)) {
      if ((await folderState(book.folderPath)) === 'missing') toRemove.push(id)
    }
    for (const id of toRemove) delete fsBooks.value[id]
    if (toRemove.length > 0) persist()
  }

  /** An inaccessible folder is not evidence that the user's book was deleted. */
  async function checkFsBook(id: string): Promise<boolean> {
    const book = fsBooks.value[id]
    if (!book) return false
    if (!isNative) return true
    const state = await folderState(book.folderPath)
    if (state === 'missing') removeFsBook(id)
    return state === 'present'
  }

  async function scanFolder(path: string): Promise<{ tracks: FsTrack[]; sizeBytes: number; isWhole: boolean }> {
    const files: { rel: string; name: string; size: number }[] = []
    const isWhole = await collectAudio(path, '', 0, files)
    files.sort((a, b) => compareFileNames(a.rel, b.rel))
    const names = chapterFileNames(files.map((f) => `${path}/${f.rel}`))

    return {
      tracks: files.map((f, i) => ({
        index: i,
        filename: names[i]!,
        path: `${path}/${f.rel}`,
        duration: 0,
        size: f.size,
      })),
      sizeBytes: files.reduce((sum, f) => sum + f.size, 0),
      isWhole,
    }
  }

  /** False: a part of it could not be read */
  async function collectAudio(
    root: string,
    rel: string,
    depth: number,
    out: { rel: string; name: string; size: number }[],
  ): Promise<boolean> {
    let entries
    try {
      const result = await Filesystem.readdir({
        path: rel ? `${root}/${rel}` : root,
        directory: Directory.ExternalStorage,
      })
      entries = result.files
    } catch {
      return false
    }
    let isWhole = true
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.type === 'directory') {
        if (depth < MAX_DEPTH) isWhole = (await collectAudio(root, childRel, depth + 1, out)) && isWhole
      } else if (AUDIO_EXT.test(entry.name)) {
        out.push({ rel: childRel, name: entry.name, size: entry.size || 0 })
      }
    }
    return isWhole
  }

  function saveFsBook(book: FsBookMeta) {
    commit({ ...fsBooks.value, [book.id]: book })
  }

  function addFsBooks(books: FsBookMeta[]) {
    const next = { ...fsBooks.value }
    for (const book of books) {
      const existing = Object.values(next).find((b) => b.folderPath === book.folderPath)
      const conflict = next[book.id]
      const id = existing?.id ?? (conflict ? filesystemPathId(book.folderPath) : book.id)
      const sameTracks =
        existing?.tracks.length === book.tracks.length &&
        existing.tracks.every((track, i) => track.path === book.tracks[i]?.path)
      const written = new Map(existing?.tracks.flatMap((track) => (track.written ? [[track.path, track.written]] : [])))
      const tracks = book.tracks.map((track) =>
        written.has(track.path) ? { written: written.get(track.path), ...track } : track,
      )
      next[id] = { ...existing, ...book, tracks, id, edition: sameTracks ? existing?.edition : undefined }
    }
    commit(next)
  }

  /** The files stay as they are: of the chapters only their names change, the order is that of the folder */
  function editFsBook(id: string, title: string, author: string, { coverDataUrl, chapters }: LocalBookChanges = {}) {
    const book = fsBooks.value[id]
    if (!book) throw new Error('Book not found')
    const edited = { ...book, title, author }
    if (coverDataUrl !== undefined) edited.coverDataUrl = coverDataUrl || undefined
    if (chapters) edited.tracks = book.tracks.map((track, i) => ({ ...track, filename: chapters[i]!.filename }))
    // Later scans skip known folders, so the correction stays
    const next = { ...fsBooks.value, [id]: edited }
    commit(next)
  }

  function removeFsBook(id: string) {
    const next = { ...fsBooks.value }
    delete next[id]
    commit(next)
  }

  function setEdition(id: string, edition: AudioEdition) {
    const book = fsBooks.value[id]
    if (!book || edition.files.length !== book.tracks.length) throw new Error('Book changed')
    if (!book.tracks.every((track, i) => track.path === edition.files[i]?.path)) throw new Error('Book changed')
    book.edition = edition
    persist()
  }

  function recordDuration(id: string, index: number, path: string, seconds: number) {
    const track = fsBooks.value[id]?.tracks[index]
    if (!track || track.path !== path || !Number.isFinite(seconds) || seconds <= 0 || track.duration === seconds) return
    track.duration = seconds
    try {
      persist()
    } catch {
      /* The measured duration still holds for this session. */
    }
  }

  /** `cloudId`: the copy of the book on the server */
  function linkToCloud(id: string, cloudId: string) {
    const book = fsBooks.value[id]
    if (book) commit({ ...fsBooks.value, [id]: { ...book, cloudId } })
  }

  /** Before the answer with the id of the new copy, which may never come; without `namesakes`, the server refused it */
  function markSent(id: string, namesakes?: string[]) {
    const book = fsBooks.value[id]
    if (book) commit({ ...fsBooks.value, [id]: { ...book, cloudId: undefined, synced: !!namesakes, namesakes } })
  }

  function getFsBook(id: string): FsBookMeta | undefined {
    return fsBooks.value[id]
  }

  /** Fetch covers from Open Library for fs books that don't have one yet. Background, non-blocking. */
  async function fetchMissingCovers(): Promise<void> {
    if (localStorage.getItem(STORAGE.ONLINE_COVERS) !== 'true') return
    const booksWithoutCover = Object.values(fsBooks.value).filter((b) => !b.coverUrl)
    if (!booksWithoutCover.length) return

    const titles = booksWithoutCover.map((b) => b.title)
    const coverMap = await fetchCoversForBooks(titles)

    let updated = false
    for (const book of booksWithoutCover) {
      const url = coverMap[book.title]
      if (url) {
        book.coverUrl = url
        updated = true
      }
    }
    if (updated) persist()
  }

  return {
    fsBooks,
    scanning,
    scanProgress,
    accessDenied,
    scan,
    openAccessSettings: () => AudioPermission.openSettings(),
    abortScan,
    validateFsBooks,
    checkFsBook,
    addFsBooks,
    saveFsBook,
    folderChanges,
    folderChange,
    isFileGone: async (path: string) => isNative && (await folderState(path)) === 'missing',
    editFsBook,
    removeFsBook,
    linkToCloud,
    markSent,
    setEdition,
    recordDuration,
    getFsBook,
    fetchMissingCovers,
    cleanTitle,
    extractAuthor,
    isLikelyNotBook,
  }
}

// ── Helpers (exported for testing) ──────────────────────────────────────

/** An injective, route-safe path identifier. Existing IDs are retained when there is no collision. */
export function filesystemPathId(path: string): string {
  const hex = Array.from(new TextEncoder().encode(path), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `fs:path:${hex}`
}

/** What the name of the folder tells of a book that is not on this device, or was not scanned yet */
export function folderBook(id: string): { title: string; author: string } | undefined {
  if (!id.startsWith('fs:')) return undefined
  const [, hex] = /^fs:path:((?:[0-9a-f]{2})+)$/.exec(id) ?? []
  const bytes = hex?.match(/../g)?.map((byte) => parseInt(byte, 16))
  const path = bytes ? new TextDecoder().decode(new Uint8Array(bytes)) : id.slice('fs:'.length)
  const name = stripAudioExtension(path.slice(path.lastIndexOf('/') + 1))
  return { title: cleanTitle(name), author: extractAuthor(name) }
}

const foldedPath = (path: string) => path.normalize('NFC').toLowerCase()

async function folderState(path: string): Promise<'present' | 'missing' | 'unknown'> {
  try {
    await Filesystem.stat({ path, directory: Directory.ExternalStorage })
    return 'present'
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === 'ENOENT' || (error instanceof Error && error.message === 'ENOENT')) return 'missing'
    // Do not guess from plugin error text: confirm absence via a successful parent listing.
    const slash = path.lastIndexOf('/')
    if (slash <= 0) return 'unknown'
    try {
      const parent = await Filesystem.readdir({ path: path.slice(0, slash), directory: Directory.ExternalStorage })
      return parent.files.some((entry) => entry.name === path.slice(slash + 1)) ? 'unknown' : 'missing'
    } catch {
      return 'unknown'
    }
  }
}

const AUTHOR_SEP = / [-–—] /

/** "Author_-_Title_(Reader)" → "Author - Title": underscores, trailing [Reader]/(Reader), stray ".mp3" */
function normalizeFolderName(folderName: string): string {
  return folderName
    .replace(/_/g, ' ')
    .replace(/\.mp3$/i, '')
    .replace(/\s*[[(][^\])]*[\])]?\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "Author - Title [Reader]" / "Author «Title» [Reader]" → "Title" */
export function cleanTitle(folderName: string): string {
  const name = normalizeFolderName(folderName)
  const parts = name.split(AUTHOR_SEP)
  if (parts.length > 1) return parts.slice(1).join(' - ').trim() || folderName
  const quoted = name.match(/«(.+?)»/)
  if (quoted?.[1]) return quoted[1].trim()
  return name || folderName
}

/** "Author - Title [Reader]" / "Author «Title» [Reader]" → "Author" */
export function extractAuthor(folderName: string): string {
  const name = normalizeFolderName(folderName)
  const parts = name.split(AUTHOR_SEP)
  if (parts.length > 1) return parts[0]?.trim() ?? ''
  const quoteStart = name.indexOf('«')
  if (quoteStart > 0) return name.slice(0, quoteStart).trim()
  return ''
}

/**
 * Heuristic: probably not an audiobook. Pass the full path ("Music/Scorpions") — Music/ means music.
 * One file is a single, unless it is an M4B (a whole audiobook in one file) or was put straight into Audiobooks/.
 */
export function isLikelyNotBook(
  folderPath: string,
  tracks: (Pick<FsTrack, 'filename'> & Partial<Pick<FsTrack, 'path'>>)[],
): boolean {
  // A file in Audiobooks/ is named after the book: "Music Theory" there is a title, not a folder of music
  if (tracks.length === 1 && tracks[0]?.path === folderPath && /^Audiobooks\/[^/\\]+$/i.test(folderPath)) return false
  if (tracks.length < 2 && !tracks.some((t) => /\.m4b$/i.test(t.filename))) return true
  return NOT_BOOK_KEYWORDS.test(folderPath)
}
