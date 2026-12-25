/**
 * Local-first data store for user data.
 *
 * All user data (progress, bookmarks, notes, tags, statuses, etc.)
 * lives in IndexedDB as the primary source of truth. Server is optional sync.
 *
 * Usage:
 *   const local = useLocalData()
 *   await local.setProgress('book-123', 42)
 *   const pct = await local.getProgress('book-123')  // 42
 */
import { STORAGE } from '../constants/storage'
import { assertOwnData } from '../utils/sessionAccount'
import { timeOf } from '../utils/serverTime'
import * as idb from 'idb-keyval'
import type { Bookmark, BookRecords, ServerBookmark, Quote, Collection, PlaybackPosition, Track, Book } from '../types'

const { createStore, get, keys, entries } = idb

/** A window whose data was replaced from another one may not write */
const guarded =
  <A extends unknown[]>(write: (...args: A) => Promise<void>) =>
  async (...args: A) => {
    assertOwnData()
    await write(...args)
  }
const set = guarded(idb.set)
const setMany = guarded(idb.setMany)
const del = guarded(idb.del)

// Separate IndexedDB stores for different data domains
const statusStore = createStore('leerio-status', 'book-status')
const progressStore = createStore('leerio-progress', 'progress')
const positionStore = createStore('leerio-position', 'position')
const bookmarkStore = createStore('leerio-bookmarks', 'bookmarks')
const noteStore = createStore('leerio-notes', 'notes')
const tagStore = createStore('leerio-tags', 'tags')
const ratingStore = createStore('leerio-ratings', 'ratings')
const quoteStore = createStore('leerio-quotes', 'quotes')
const collectionStore = createStore('leerio-collections', 'collections')
/** Notes, tags and ratings the server has not confirmed yet, as `notes:7` */
const pendingStore = createStore('leerio-pending', 'pending')
const settingsStore = createStore('leerio-settings', 'settings')
const trackMetaStore = createStore('leerio-track-meta', 'track-meta')
const booksStore = createStore('leerio-books-meta', 'books-meta')
const CATALOG_KEY = 'all_books'

const backupStores = {
  statuses: statusStore,
  progress: progressStore,
  positions: positionStore,
  bookmarks: bookmarkStore,
  notes: noteStore,
  tags: tagStore,
  ratings: ratingStore,
  quotes: quoteStore,
  collections: collectionStore,
  pending: pendingStore,
  settings: settingsStore,
}

/** One value for each book */
const recordStores: Record<keyof BookRecords, ReturnType<typeof createStore>> = {
  notes: noteStore,
  tags: tagStore,
  ratings: ratingStore,
}

export type BackupData = Record<string, [string, unknown][]>

/** Read only saved user content for the private, offline Memory screen. */
export async function readMemoryData() {
  const [notes, bookmarks, saved] = await Promise.all([entries(noteStore), entries(bookmarkStore), entries(quoteStore)])
  const quotes = (saved as [IDBValidKey, Quote][]).filter(([, quote]) => !quote?.deleted)
  const kept = (bookmarks as [IDBValidKey, StoredBookmark[]][]).map(([id, list]): [IDBValidKey, unknown] => [
    id,
    list.map(readBookmark).filter((b) => !b.deleted),
  ])
  return { notes, bookmarks: kept, quotes }
}

export async function exportLocalData(): Promise<BackupData> {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(backupStores).map(async ([name, store]) => [
        name,
        (await entries(store)).map(([key, value]) => [String(key), value]),
      ]),
    ),
  )
}

/** Restore only missing entries, never overwrite live data with an old backup. */
export async function importLocalData(data: BackupData): Promise<void> {
  for (const [name, store] of Object.entries(backupStores)) {
    const values = data[name] ?? []
    const existing = new Set((await keys(store)).map(String))
    const missing = values.filter(([key]) => !existing.has(key))
    await setMany(missing, store)
    // Back from the file, they go to the server as well: a sync would take what it lacks for deleted
    if (name in recordStores) {
      await setMany(
        missing.map(([key]) => [`${name}:${key}`, Date.now()]),
        pendingStore,
      )
    }
  }
}

// ── Data of one account ──────────────────────────────────────────

const stashStore = createStore('leerio-account-stash', 'stash')

/** Places of books, whatever store they are in: kept under `localStorage` in the dump */
const LOCAL = 'localStorage'

/** Stores keyed by book. The rest hold one person's lists and settings as a whole. */
const byBook = new Set(['statuses', 'progress', 'positions', 'bookmarks', 'notes', 'tags', 'ratings'])

/** Catalog and uploaded books live on the server; fs: and lb: books live on the device */
export function isServerBook(bookId: string): boolean {
  return /^(\d+$|ub:)/.test(bookId)
}

const belongsToAccount = (store: string, key: string) => !byBook.has(store) || isServerBook(key)

/** The last book played and the usual speed are one's own, whatever book it is */
function accountLocalKeys(): string[] {
  const byBook = [STORAGE.POSITION_PREFIX, STORAGE.BOOK_RATE_PREFIX]
  return Object.keys(localStorage).filter(
    (key) =>
      key === STORAGE.LAST_PLAYED ||
      key === STORAGE.PLAYBACK_RATE ||
      byBook.some((prefix) => key.startsWith(prefix) && isServerBook(key.slice(prefix.length))),
  )
}

function readJson(raw: string | null | undefined): unknown {
  try {
    return JSON.parse(raw || 'null')
  } catch {
    return null
  }
}

/** Unlike a backup file, keys keep their type: quotes are found by number */
export type AccountData = Record<string, [IDBValidKey, unknown][]>

export async function readAccountData(): Promise<AccountData> {
  const data: AccountData = {}
  for (const [name, store] of Object.entries(backupStores)) {
    data[name] = (await entries(store)).filter(([key]) => belongsToAccount(name, String(key)))
  }
  data[LOCAL] = accountLocalKeys().map((key) => [key, localStorage.getItem(key)])
  return data
}

export async function clearAccountData(): Promise<void> {
  for (const [name, store] of Object.entries(backupStores)) {
    for (const key of await keys(store)) if (belongsToAccount(name, String(key))) await idb.del(key, store)
  }
  // Answers of the server kept for offline are the leaving person's too
  for (const key of await keys(booksStore)) await idb.del(key, booksStore)
  const cached = Object.keys(localStorage).filter((key) => key.startsWith(STORAGE.CACHE_PREFIX))
  for (const key of [...accountLocalKeys(), ...cached]) localStorage.removeItem(key)
  // Where the browser refuses this storage, nothing is kept in it either
  if ('caches' in globalThis) await Promise.all(WORKER_CACHES.map((name) => caches.delete(name).catch(() => false)))
}

/** Covers and sound of personal books among the rest; the names are those of vite.config.ts */
const WORKER_CACHES = ['cover-cache', 'audio-cache']

const updatedAt = (value: unknown) => timeOf((value as { updated?: string } | null)?.updated)

function mergeValue(store: string, mine: unknown, saved: unknown): unknown {
  if (store === 'progress') return Math.max(Number(mine) || 0, Number(saved) || 0)
  if (store === 'bookmarks') {
    const list = (mine as StoredBookmark[]).map(readBookmark)
    const known = new Set(list.map((b) => `${b.track}:${b.time}`))
    const ids = new Set(list.map((b) => b.id))
    for (const b of (saved as StoredBookmark[]).map(readBookmark)) {
      if (known.has(`${b.track}:${b.time}`)) continue
      list.push(ids.has(b.id) ? { ...b, id: Math.max(...list.map((x) => x.id)) + 1 } : b)
    }
    return list
  }
  return updatedAt(saved) > updatedAt(mine) ? saved : mine
}

/** Put saved data next to what is here. Repeating it changes nothing. */
export async function addAccountData(data: AccountData): Promise<void> {
  for (const [name, store] of Object.entries(backupStores)) {
    for (const [key, saved] of data[name] ?? []) {
      const mine = await get(key, store)
      await idb.set(key, mine === undefined ? saved : mergeValue(name, mine, saved), store)
    }
  }
  for (const [name, saved] of data[LOCAL] ?? []) {
    const key = String(name)
    const mine = localStorage.getItem(key)
    if (mine === null || updatedAt(readJson(saved as string)) > updatedAt(readJson(mine))) {
      localStorage.setItem(key, saved as string)
    }
  }
}

export const readAccountStash = (account: string) => get<AccountData>(account, stashStore)
export const writeAccountStash = (account: string, data: AccountData) => idb.set(account, data, stashStore)
export const deleteAccountStash = (account: string) => idb.del(account, stashStore)

export interface LocalBookStatus {
  status: string
  updated: string
}

/** Earlier versions kept the server's rows as they came: `track_index`/`position` instead of ours */
type StoredBookmark = Bookmark | ServerBookmark

function readBookmark(b: StoredBookmark): Bookmark {
  if (!('track_index' in b)) return b
  return { id: b.id, serverId: b.id, track: b.track_index, time: b.position, note: b.note, ts: b.created_at }
}

export function useLocalData() {
  // ── Book Status ──────────────────────────────────────────────
  async function getBookStatus(bookId: string): Promise<LocalBookStatus | undefined> {
    return get<LocalBookStatus>(bookId, statusStore)
  }

  async function setBookStatus(bookId: string, status: string): Promise<void> {
    await set(bookId, { status, updated: new Date().toISOString() }, statusStore)
  }

  async function removeBookStatus(bookId: string): Promise<void> {
    await del(bookId, statusStore)
  }

  async function getAllBookStatuses(): Promise<Record<string, LocalBookStatus>> {
    const all = (await entries(statusStore)) as unknown as [IDBValidKey, LocalBookStatus][]
    const map: Record<string, LocalBookStatus> = {}
    for (const [k, v] of all) map[String(k)] = v
    return map
  }

  // ── Progress ─────────────────────────────────────────────────
  async function getProgress(bookId: string): Promise<number | undefined> {
    return get<number>(bookId, progressStore)
  }

  async function setProgress(bookId: string, percent: number): Promise<void> {
    await set(bookId, percent, progressStore)
  }

  async function getAllProgress(): Promise<Record<string, number>> {
    const all = (await entries(progressStore)) as unknown as [IDBValidKey, number][]
    const map: Record<string, number> = {}
    for (const [k, v] of all) map[String(k)] = v
    return map
  }

  // ── Playback Position ────────────────────────────────────────
  async function getPosition(bookId: string): Promise<PlaybackPosition | undefined> {
    return get<PlaybackPosition>(bookId, positionStore)
  }

  async function setPosition(bookId: string, pos: PlaybackPosition): Promise<void> {
    await set(bookId, pos, positionStore)
  }

  // ── Bookmarks ────────────────────────────────────────────────
  /** Everything stored, deletions the server has not confirmed included */
  async function storedBookmarks(bookId: string): Promise<Bookmark[]> {
    return ((await get<StoredBookmark[]>(bookId, bookmarkStore)) ?? []).map(readBookmark)
  }

  async function getBookmarks(bookId: string): Promise<Bookmark[]> {
    return (await storedBookmarks(bookId)).filter((b) => !b.deleted)
  }

  async function getAllBookmarks(): Promise<Record<string, Bookmark[]>> {
    const all = (await entries(bookmarkStore)) as [IDBValidKey, StoredBookmark[]][]
    return Object.fromEntries(all.map(([k, list]) => [String(k), list.map(readBookmark)]))
  }

  async function addBookmark(bookId: string, bm: Omit<Bookmark, 'id'>): Promise<Bookmark> {
    const list = await storedBookmarks(bookId)
    const entry: Bookmark = { ...bm, id: Math.max(Date.now(), ...list.map((b) => b.id + 1)) }
    await set(bookId, [...list, entry], bookmarkStore)
    return entry
  }

  async function patchBookmark(bookId: string, bookmarkId: number, patch: Partial<Bookmark>): Promise<void> {
    const list = await storedBookmarks(bookId)
    await set(
      bookId,
      list.map((b) => (b.id === bookmarkId ? { ...b, ...patch } : b)),
      bookmarkStore,
    )
  }

  async function removeBookmark(bookId: string, bookmarkId: number): Promise<void> {
    const list = await storedBookmarks(bookId)
    await set(
      bookId,
      list.filter((b) => b.id !== bookmarkId),
      bookmarkStore,
    )
  }

  /** Store the synced list; what the listener changed while it was being built wins. */
  async function mergeBookmarks(bookId: string, before: Bookmark[], synced: Bookmark[]): Promise<void> {
    const was = new Map(before.map((b) => [b.id, JSON.stringify(b)]))
    const now = await storedBookmarks(bookId)
    const nowIds = new Set(now.map((b) => b.id))
    const touched = new Map(now.filter((b) => was.get(b.id) !== JSON.stringify(b)).map((b) => [b.id, b]))
    const result = synced
      .filter((b) => nowIds.has(b.id) || !was.has(b.id))
      .map((b) => {
        const mine = touched.get(b.id)
        return mine ? { ...mine, serverId: mine.serverId ?? b.serverId } : b
      })
    const resultIds = new Set(result.map((b) => b.id))
    await set(bookId, [...result, ...[...touched.values()].filter((b) => !resultIds.has(b.id))], bookmarkStore)
  }

  // ── Order of chapters ────────────────────────────────────────
  /**
   * The chapters of a book have changed: `order[new] = old`, -1 for an added one. The saved place and the
   * bookmarks stay with their file. A removed chapter takes its bookmarks along, and a place in it moves to
   * the chapter that followed. Returns the way back.
   */
  async function moveChapters(bookId: string, order: number[]): Promise<() => Promise<void>> {
    const placeOf = new Map(order.map((from, to) => [from, to]))
    function movedPlace(place: PlaybackPosition): PlaybackPosition {
      const { track_index: was, finished } = place
      const next = [...placeOf.keys()].filter((index) => index > was).sort((a, b) => a - b)[0]
      const now = placeOf.get(was)
      const moved = {
        ...place,
        track_index: now ?? placeOf.get(next ?? -1) ?? 0,
        ...(now === undefined && { position: 0 }),
      }
      // Chapters added after the end: the book goes on
      return finished && moved.track_index !== order.length - 1 ? { ...moved, finished: false } : moved
    }
    const key = `${STORAGE.POSITION_PREFIX}${bookId}`
    const bookmarks = await storedBookmarks(bookId)
    const position = await getPosition(bookId)
    let instant: string | null = null

    const undo = async () => {
      if (instant) localStorage.setItem(key, instant)
      if (bookmarks.length) await set(bookId, bookmarks, bookmarkStore)
      if (position) await setPosition(bookId, position)
    }
    try {
      if (bookmarks.length) {
        await set(
          bookId,
          bookmarks.flatMap((b) => (placeOf.has(b.track) ? { ...b, track: placeOf.get(b.track)! } : [])),
          bookmarkStore,
        )
      }
      if (position) await setPosition(bookId, movedPlace(position))
      // Last and without a pause before the caller goes on: the player saves its place every second
      instant = localStorage.getItem(key)
      const place = readJson(instant) as PlaybackPosition | null
      if (place) localStorage.setItem(key, JSON.stringify(movedPlace(place)))
      return undo
    } catch (error) {
      await undo().catch(() => {})
      throw error
    }
  }

  // ── A note, tags and a rating of a book ──────────────────────
  type Kind = keyof BookRecords

  async function getRecord<K extends Kind>(kind: K, bookId: string): Promise<BookRecords[K] | undefined> {
    return get(bookId, recordStores[kind])
  }

  async function getRecords<K extends Kind>(kind: K): Promise<Record<string, BookRecords[K]>> {
    return Object.fromEntries((await entries(recordStores[kind])).map(([key, value]) => [String(key), value]))
  }

  /** An empty value is no record */
  async function setRecord<K extends Kind>(kind: K, bookId: string, value: BookRecords[K] | undefined): Promise<void> {
    const empty = !value || (Array.isArray(value) && !value.length)
    await (empty ? del(bookId, recordStores[kind]) : set(bookId, value, recordStores[kind]))
  }

  /** Book → the moment of its last change */
  async function getPending(kind: Kind): Promise<Map<string, number>> {
    const rows = (await entries(pendingStore)) as [IDBValidKey, number][]
    const own = rows.filter(([key]) => String(key).startsWith(kind + ':'))
    return new Map(own.map(([key, at]) => [String(key).slice(kind.length + 1), at]))
  }

  async function markPending(kind: Kind, bookId: string): Promise<void> {
    const before = (await get<number>(`${kind}:${bookId}`, pendingStore)) ?? 0
    await set(`${kind}:${bookId}`, Math.max(Date.now(), before + 1), pendingStore)
  }

  /** Confirmed as it was at `at`: a change made since then still waits */
  async function clearPending(kind: Kind, bookId: string, at: number): Promise<void> {
    if ((await get<number>(`${kind}:${bookId}`, pendingStore)) === at) await del(`${kind}:${bookId}`, pendingStore)
  }

  // ── A deleted book ───────────────────────────────────────────
  async function forgetPlace(bookId: string): Promise<void> {
    localStorage.removeItem(`${STORAGE.POSITION_PREFIX}${bookId}`)
    await Promise.all([progressStore, positionStore].map((store) => del(bookId, store)))
  }

  /** Everything kept under the book's own name; quotes and collections only refer to it */
  async function forgetBook(bookId: string): Promise<void> {
    const kinds = Object.keys(recordStores) as Kind[]
    const stores = [statusStore, bookmarkStore, trackMetaStore, booksStore, ...Object.values(recordStores)]
    await Promise.all([
      forgetPlace(bookId),
      ...stores.map((store) => del(bookId, store)),
      ...kinds.map((kind) => del(`${kind}:${bookId}`, pendingStore)),
    ])
    localStorage.removeItem(`${STORAGE.BOOK_RATE_PREFIX}${bookId}`)
    if ((readJson(localStorage.getItem(STORAGE.LAST_PLAYED)) as { id?: string } | null)?.id === bookId) {
      localStorage.removeItem(STORAGE.LAST_PLAYED)
    }
  }

  // ── Quotes and collections ───────────────────────────────────
  /** With the ones deleted here that the server still has to delete */
  async function storedQuotes(): Promise<Quote[]> {
    return ((await entries(quoteStore)) as [IDBValidKey, Quote][]).map(([, v]) => v)
  }

  async function getQuotes(): Promise<Quote[]> {
    return (await storedQuotes()).filter((q) => !q.deleted)
  }

  async function saveQuote(quote: Quote): Promise<void> {
    await set(String(quote.id), quote, quoteStore)
  }

  async function addQuote(quote: Omit<Quote, 'id'>): Promise<Quote> {
    const ids = (await keys(quoteStore)).map(Number)
    const entry: Quote = { ...quote, id: Math.max(Date.now(), ...ids.map((id) => id + 1)) }
    await saveQuote(entry)
    return entry
  }

  async function deleteQuote(quoteId: number): Promise<void> {
    await del(String(quoteId), quoteStore)
  }

  async function storedCollections(): Promise<Collection[]> {
    const all = (await entries(collectionStore)) as [IDBValidKey, Collection][]
    // Earlier versions kept the server's numbers
    return all.map(([, v]) => ({ ...v, books: v.books.map(String) }))
  }

  async function getCollections(): Promise<Collection[]> {
    return (await storedCollections()).filter((c) => !c.deleted)
  }

  async function saveCollection(col: Collection): Promise<void> {
    await set(String(col.id), col, collectionStore)
  }

  async function deleteCollection(colId: number): Promise<void> {
    await del(String(colId), collectionStore)
  }

  // ── Track Metadata (for offline playback) ─────────────────────────
  async function getTrackMeta(bookId: string): Promise<Track[] | undefined> {
    return get<Track[]>(bookId, trackMetaStore)
  }

  async function setTrackMeta(bookId: string, tracks: Track[]): Promise<void> {
    await set(bookId, tracks, trackMetaStore)
  }

  // ── Books Metadata (offline browsing, titles in Memory) ─────────────
  async function getBooks(): Promise<Book[]> {
    return (await get<Book[]>(CATALOG_KEY, booksStore)) ?? []
  }

  async function setBooks(books: Book[]): Promise<void> {
    await set(CATALOG_KEY, books, booksStore)
  }

  /** A server book that was opened or listened to: it may be missing from the public catalog */
  async function rememberBook(book: Book): Promise<void> {
    // A copy without Vue's proxies, which IndexedDB refuses
    await set(book.id, JSON.parse(JSON.stringify(book)), booksStore)
  }

  async function getSeenBook(bookId: string): Promise<Book | undefined> {
    return get<Book>(bookId, booksStore)
  }

  /** Every server book this device has met */
  async function getKnownBooks(): Promise<Book[]> {
    const rows = (await entries(booksStore)) as [IDBValidKey, Book | Book[]][]
    return rows.flatMap(([, value]) => value)
  }

  // ── Settings ─────────────────────────────────────────────────
  async function getSettings(): Promise<{ yearly_goal: number; playback_speed: number } | undefined> {
    return get('user_settings', settingsStore)
  }

  async function setSettings(s: { yearly_goal?: number; playback_speed?: number }): Promise<void> {
    const current = (await getSettings()) ?? { yearly_goal: 24, playback_speed: 1 }
    await set('user_settings', { ...current, ...s }, settingsStore)
  }

  // ── Bulk import (for initial sync from server) ────────────────
  async function bulkImport<T>(data: Record<string, T>, store: ReturnType<typeof createStore>): Promise<void> {
    const entries = Object.entries(data) as [IDBValidKey, T][]
    if (entries.length) await setMany(entries, store)
  }

  const importStatuses = (data: Record<string, LocalBookStatus>) => bulkImport(data, statusStore)
  const importProgress = (data: Record<string, number>) => bulkImport(data, progressStore)

  // ── Key counts (for UI) ──────────────────────────────────────
  async function bookmarkCount(): Promise<number> {
    return (await keys(bookmarkStore)).length
  }

  return {
    // Status
    getBookStatus,
    setBookStatus,
    removeBookStatus,
    getAllBookStatuses,
    importStatuses,
    // Progress
    getProgress,
    setProgress,
    getAllProgress,
    importProgress,
    // Position
    getPosition,
    setPosition,
    // Bookmarks
    getBookmarks,
    getAllBookmarks,
    addBookmark,
    patchBookmark,
    removeBookmark,
    mergeBookmarks,
    moveChapters,
    bookmarkCount,
    // Notes, tags, ratings
    getRecord,
    getRecords,
    setRecord,
    getPending,
    markPending,
    clearPending,
    forgetPlace,
    forgetBook,
    // Quotes
    storedQuotes,
    getQuotes,
    saveQuote,
    addQuote,
    deleteQuote,
    // Collections
    storedCollections,
    getCollections,
    saveCollection,
    deleteCollection,
    // Track metadata
    getTrackMeta,
    setTrackMeta,
    // Books metadata
    getBooks,
    setBooks,
    rememberBook,
    getSeenBook,
    getKnownBooks,
    // Settings
    getSettings,
    setSettings,
  }
}
