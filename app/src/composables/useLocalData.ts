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
import { mergeList, mergeText } from '../utils/merge'
import { timeOf } from '../utils/serverTime'
import * as idb from 'idb-keyval'
import type {
  Bookmark,
  BookRecords,
  ServerBookmark,
  Synced,
  SyncedEntry,
  Quote,
  Collection,
  PlaybackPosition,
  Track,
  Book,
} from '../types'

const { createStore, get, keys, entries } = idb
type Store = ReturnType<typeof createStore>

/** A window whose data was replaced from another one may not write */
const guarded =
  <A extends unknown[]>(write: (...args: A) => Promise<void>) =>
  async (...args: A) => {
    assertOwnData()
    await write(...args)
  }
const set = guarded(idb.set)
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
/** How records stand with the server: a `Synced` for `notes:7` */
const syncStore = createStore('leerio-synced', 'synced')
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
  settings: settingsStore,
}

/** Everything of one person, what the server is known to have included */
const personalStores = { ...backupStores, synced: syncStore }

/** One value for each book */
const recordStores: Record<keyof BookRecords, Store> = {
  statuses: statusStore,
  notes: noteStore,
  tags: tagStore,
  ratings: ratingStore,
  progress: progressStore,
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

/** How an entry of a list stands with the server of one account means nothing in a file */
const SERVER_SIDE = new Set(['serverId', 'base', 'seen', 'past', 'sent', 'at'])
const unsynced = <T extends SyncedEntry>(entry: T) =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => !SERVER_SIDE.has(key))) as unknown as T
const LISTS = ['quotes', 'collections']

function portable(store: string, value: unknown): unknown {
  if (LISTS.includes(store)) return unsynced(value as SyncedEntry)
  if (store === 'bookmarks') {
    return (value as StoredBookmark[])
      .map(readBookmark)
      .filter((b) => !b.deleted)
      .map(unsynced)
  }
  return value
}

export async function exportLocalData(): Promise<BackupData> {
  const data: BackupData = {}
  for (const [name, store] of Object.entries(backupStores)) {
    const rows = (await entries(store)).filter(([, value]) => !(value as SyncedEntry | undefined)?.deleted)
    data[name] = rows.map(([key, value]) => [String(key), portable(name, value)])
  }
  return data
}

/** What is here stays; texts, tags and bookmarks of the file are put next to it */
export async function importLocalData(data: BackupData): Promise<void> {
  for (const [name, store] of Object.entries(backupStores)) {
    const rows = (data[name] ?? []).map(([key, value]): [string, unknown] => [key, portable(name, value)])
    if (LISTS.includes(name)) {
      await addToList(store, rows, (here, added) => ({ ...added, ...here }) as ListEntry)
      continue
    }
    for (const [key, added] of rows) {
      const here = await get(key, store)
      if (here === undefined) await set(key, added, store)
      else if (name === 'bookmarks') await set(key, joinRow(name, here, added), store)
      else if (name === 'notes' || name === 'tags') await set(key, joinRow(name, added, here), store)
    }
  }
}

type ListEntry = Quote | Collection
type Rows = [IDBValidKey, unknown][]

/** One and the same: a quote by its text, a collection by its name */
function isTwin(a: ListEntry, b: ListEntry): boolean {
  if (a.uid && a.uid === b.uid) return true
  if (!a.deleted !== !b.deleted || (a.serverId && b.serverId && a.serverId !== b.serverId)) return false
  if ('name' in a) return 'name' in b && a.name.trim() === b.name.trim()
  return 'text' in b && a.text === b.text && a.book === b.book
}

/** The server knows the entry by its own name for it, if it knows it at all */
const uidOf = (here: SyncedEntry, added: SyncedEntry) => (here.serverId ? here : added).uid

/** Entries added to a list: `join` puts together two that are one and the same */
async function addToList(store: Store, rows: Rows, join: (here: ListEntry, added: ListEntry) => ListEntry) {
  const here = ((await entries(store)) as [IDBValidKey, ListEntry][]).map(([, entry]) => entry)
  for (const [, row] of rows) {
    const added = row as ListEntry
    const twin = here.find((entry) => isTwin(entry, added))
    const next = twin ? join(twin, added) : added
    if (twin) {
      if ('name' in twin && 'name' in added && 'name' in next) {
        next.books = [...new Set([...twin.books, ...added.books].map(String))]
      }
      next.id = twin.id
      next.uid = uidOf(twin, added)
      here.splice(here.indexOf(twin), 1)
    } else if (here.some((entry) => entry.id === next.id)) {
      // The same number was given to another entry on another device
      next.id = Math.max(Date.now(), ...here.map((entry) => entry.id + 1))
    }
    here.push(next)
    await idb.set(String(next.id), next, store)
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

/** Only catalog books have records on the server */
export function isCatalogBook(bookId: string): boolean {
  return /^\d+$/.test(bookId)
}

const belongsToAccount = (store: string, key: string) => !byBook.has(store) || isServerBook(key)

/** The last book played and the usual speed are one's own, whatever book it is */
function accountLocalKeys(): string[] {
  const byBook = [STORAGE.POSITION_PREFIX, STORAGE.BOOK_RATE_PREFIX]
  return Object.keys(localStorage).filter(
    (key) =>
      key === STORAGE.LAST_PLAYED ||
      key === STORAGE.DATA_EMAIL ||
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
  for (const [name, store] of Object.entries(personalStores)) {
    data[name] = (await entries(store)).filter(([key]) => belongsToAccount(name, String(key)))
  }
  data[LOCAL] = accountLocalKeys().map((key) => [key, localStorage.getItem(key)])
  return data
}

export async function clearAccountData(): Promise<void> {
  for (const [name, store] of Object.entries(personalStores)) {
    for (const key of await keys(store)) if (belongsToAccount(name, String(key))) await idb.del(key, store)
  }
  // Answers of the server kept for offline are the leaving person's too; books added from files are the device's
  for (const key of await keys(booksStore)) if (!String(key).startsWith('lb:')) await idb.del(key, booksStore)
  const cached = Object.keys(localStorage).filter((key) => key.startsWith(STORAGE.CACHE_PREFIX))
  for (const key of [...accountLocalKeys(), ...cached]) localStorage.removeItem(key)
  // Where the browser refuses this storage, nothing is kept in it either
  if ('caches' in globalThis) await Promise.all(WORKER_CACHES.map((name) => caches.delete(name).catch(() => false)))
}

/** Covers and sound of personal books among the rest; the names are those of vite.config.ts */
const WORKER_CACHES = ['cover-cache', 'audio-cache']

const updatedAt = (value: unknown) => timeOf((value as { updated?: string } | null)?.updated)

/** What a guest left here (`mine`) next to what the account had: nothing written is lost */
function joinRow(store: string, mine: unknown, saved: unknown): unknown {
  switch (store) {
    case 'progress':
      return Math.max(Number(mine) || 0, Number(saved) || 0)
    case 'positions':
      return updatedAt(saved) > updatedAt(mine) ? saved : mine
    case 'notes':
      return mergeText({ mine: mine as string, theirs: saved as string })
    case 'tags':
      return mergeList({ mine: mine as string[], theirs: saved as string[] })
    case 'bookmarks':
      return joinBookmarks((mine as StoredBookmark[]).map(readBookmark), (saved as StoredBookmark[]).map(readBookmark))
    case 'synced':
      // Already in touch with the server: `saved` is what was put aside before that
      return 'base' in (mine as Synced) || 'seen' in (mine as Synced) ? mine : saved
    default:
      return saved
  }
}

function joinBookmarks(mine: Bookmark[], saved: Bookmark[]): Bookmark[] {
  const list = [...mine]
  for (const b of saved) {
    const at = list.findIndex(
      (m) =>
        (m.uid && m.uid === b.uid) ||
        (m.track === b.track && m.time === b.time && (!m.serverId || !b.serverId || m.serverId === b.serverId)),
    )
    const twin = list[at]
    if (twin) {
      const note = mergeText({ mine: twin.note, theirs: b.note }) ?? ''
      list[at] = { ...twin, ...b, id: twin.id, uid: uidOf(twin, b), note, deleted: twin.deleted && b.deleted }
    } else {
      list.push(list.some((m) => m.id === b.id) ? { ...b, id: Math.max(...list.map((m) => m.id)) + 1 } : b)
    }
  }
  return list
}

/** Put saved data next to what is here. Repeating it changes nothing. */
export async function addAccountData(data: AccountData): Promise<void> {
  for (const [name, store] of Object.entries(personalStores)) {
    const rows = data[name] ?? []
    if (LISTS.includes(name)) {
      await addToList(store, rows, (here, saved) => ({ ...here, ...saved }) as ListEntry)
      continue
    }
    for (const [key, saved] of rows) {
      const mine = await get(key, store)
      await idb.set(key, mine === undefined ? saved : joinRow(name, mine, saved), store)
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

/** A guest's changes: when they were made says nothing next to what the account has */
export async function forgetTimes(): Promise<void> {
  const timeless = <T extends Synced>({ at: _, ...row }: T) => row
  for (const [key, row] of (await entries(syncStore)) as [IDBValidKey, Synced][]) {
    if (row.at !== undefined) await idb.set(key, timeless(row), syncStore)
  }
  for (const store of [quoteStore, collectionStore]) {
    for (const [key, entry] of (await entries(store)) as [IDBValidKey, ListEntry][]) {
      if (entry.at !== undefined) await idb.set(key, timeless(entry), store)
    }
  }
  for (const [key, list] of (await entries(bookmarkStore)) as [IDBValidKey, StoredBookmark[]][]) {
    if (list.some((b) => 'at' in b)) await idb.set(key, list.map(readBookmark).map(timeless), bookmarkStore)
  }
}

/** Whose data was put aside, where it is known */
export const emailOf = (data: AccountData | undefined) =>
  data?.[LOCAL]?.find(([key]) => key === STORAGE.DATA_EMAIL)?.[1] as string | undefined

/** The data of an account that is gone together with its server, for the new one: the server knows none of it */
export function unsyncedAccountData(data: AccountData): AccountData {
  const known = Object.entries(data).filter(([name]) => name !== 'synced')
  const rows = known.map(([name, list]): [string, AccountData[string]] => {
    const kept = list.filter(([, value]) => !(value as SyncedEntry | null)?.deleted)
    return [name, kept.map(([key, value]) => [key, portable(name, value)])]
  })
  return Object.fromEntries(rows)
}

export const readAccountStash = (account: string) => get<AccountData>(account, stashStore)
export const stashedAccounts = async () => (await keys(stashStore)).map(String)
export const writeAccountStash = (account: string, data: AccountData) => idb.set(account, data, stashStore)
export const deleteAccountStash = (account: string) => idb.del(account, stashStore)

/** Earlier versions kept the server's rows as they came: `track_index`/`position` instead of ours */
type StoredBookmark = Bookmark | ServerBookmark

function readBookmark(b: StoredBookmark): Bookmark {
  // Without `base` it is of an earlier version too: `dirty` said there that the server has another note
  if (!('track_index' in b)) return b.serverId && !('base' in b || 'dirty' in b) ? { ...b, base: b.note } : b
  const { id, track_index: track, position: time, note, created_at: ts } = b
  return { id, serverId: id, track, time, note, base: note, ts }
}

/** A bookmark and its book */
export interface BookBookmark extends Bookmark {
  bookId: string
}

export function useLocalData() {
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

  async function getPositions(): Promise<Record<string, PlaybackPosition>> {
    const all = (await entries(positionStore)) as [IDBValidKey, PlaybackPosition][]
    return Object.fromEntries(all.map(([bookId, place]) => [String(bookId), place]))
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

  /** Of all books, each with its book */
  async function storedMarks(): Promise<BookBookmark[]> {
    const all = (await entries(bookmarkStore)) as [IDBValidKey, StoredBookmark[]][]
    return all.flatMap(([bookId, list]) => list.map((b) => ({ ...readBookmark(b), bookId: String(bookId) })))
  }

  async function saveMark({ bookId, ...mark }: BookBookmark): Promise<void> {
    const list = await storedBookmarks(bookId)
    const known = list.some((b) => b.id === mark.id)
    await set(bookId, known ? list.map((b) => (b.id === mark.id ? mark : b)) : [...list, mark], bookmarkStore)
  }

  async function dropMark({ bookId, id }: BookBookmark): Promise<void> {
    const list = await storedBookmarks(bookId)
    await set(
      bookId,
      list.filter((b) => b.id !== id),
      bookmarkStore,
    )
  }

  async function addBookmark(bookId: string, bm: Omit<Bookmark, 'id'>): Promise<Bookmark> {
    const list = await storedBookmarks(bookId)
    const entry: Bookmark = { ...bm, id: Math.max(Date.now(), ...list.map((b) => b.id + 1)) }
    await set(bookId, [...list, entry], bookmarkStore)
    return entry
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

  // ── A status, a note, tags and a rating of a book ──────────────────────
  type Kind = keyof BookRecords
  type SyncKind = Kind | 'quotes' | 'collections' | 'bookmarks' | 'settings'

  /** A status is kept with its time, as earlier versions and backup files have it */
  const read = <K extends Kind>(kind: K, value: unknown) =>
    (kind === 'statuses' ? (value as { status: string } | undefined)?.status : value) as BookRecords[K] | undefined

  async function getRecord<K extends Kind>(kind: K, bookId: string): Promise<BookRecords[K] | undefined> {
    return read(kind, await get(bookId, recordStores[kind]))
  }

  async function getRecords<K extends Kind>(kind: K): Promise<Record<string, BookRecords[K]>> {
    const rows = await entries(recordStores[kind])
    return Object.fromEntries(rows.map(([key, value]) => [String(key), read(kind, value)!]))
  }

  /** An empty value is no record */
  async function setRecord<K extends Kind>(kind: K, bookId: string, value: BookRecords[K] | undefined): Promise<void> {
    if (!value || (Array.isArray(value) && !value.length)) return del(bookId, recordStores[kind])
    const row = kind === 'statuses' ? { status: value, updated: new Date().toISOString() } : value
    await set(bookId, row, recordStores[kind])
  }

  /** Key → how the record stands with the server. Of lists, only the entries that are gone are here */
  async function getSyncRows<T>(kind: SyncKind): Promise<Map<string, Synced<T>>> {
    const rows = (await entries(syncStore)) as [IDBValidKey, Synced<T>][]
    const own = rows.filter(([key]) => String(key).startsWith(kind + ':'))
    return new Map(own.map(([key, row]) => [String(key).slice(kind.length + 1), row]))
  }

  const getSyncRow = <T>(kind: SyncKind, key: string) => get<Synced<T>>(`${kind}:${key}`, syncStore)

  async function setSyncRow<T>(kind: SyncKind, key: string, row: Synced<T>): Promise<void> {
    const known = Object.entries(row).filter(([, value]) => value !== undefined)
    await (known.length
      ? set(`${kind}:${key}`, Object.fromEntries(known), syncStore)
      : del(`${kind}:${key}`, syncStore))
  }

  /** The time of a change made here: it decides between two changes of a single value */
  async function markChanged(kind: Kind, bookId: string): Promise<void> {
    await setSyncRow(kind, bookId, { ...(await getSyncRow(kind, bookId)), at: Date.now() })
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
      ...kinds.map((kind) => del(`${kind}:${bookId}`, syncStore)),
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

  /** A server book that was opened or listened to, a book of a restored backup: neither is in the public catalog */
  async function rememberBook(book: Book): Promise<void> {
    // A copy without Vue's proxies, which IndexedDB refuses
    await set(book.id, JSON.parse(JSON.stringify(book)), booksStore)
  }

  async function getSeenBook(bookId: string): Promise<Book | undefined> {
    return get<Book>(bookId, booksStore)
  }

  /** Every book this device has met */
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

  // ── Key counts (for UI) ──────────────────────────────────────
  async function bookmarkCount(): Promise<number> {
    return (await keys(bookmarkStore)).length
  }

  return {
    // Progress
    getProgress,
    setProgress,
    getAllProgress,
    // Position
    getPosition,
    getPositions,
    setPosition,
    // Bookmarks
    getBookmarks,
    addBookmark,
    storedMarks,
    saveMark,
    dropMark,
    moveChapters,
    bookmarkCount,
    // Notes, tags, ratings
    getRecord,
    getRecords,
    setRecord,
    getSyncRows,
    getSyncRow,
    setSyncRow,
    markChanged,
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
