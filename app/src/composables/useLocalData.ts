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
import { isAbsentBook, isUploadedBook, maySame, movedBooks, type KnownBook } from '../utils/bookNumbers'
import { deviceBook } from '../utils/deviceBook'
import { exclusive } from '../utils/exclusive'
import { assertOwnData, leaveFormerWindows, sessionAccount, tracked } from '../utils/sessionAccount'
import {
  beginNumbering,
  endNumbering,
  goBy,
  isNumberingUnderWay,
  isSameServer,
  serverHere,
} from '../utils/serverNumbers'
import { mergeList, mergeText } from '../utils/merge'
import { chapterHere, isSameChapterOf, marksAfter, ownNames, portablePlace } from '../utils/places'
import { timeOf } from '../utils/serverTime'
import * as idb from 'idb-keyval'
import { useFileScanner } from './useFileScanner'
import { useOfflineCache } from './useOfflineCache'
import { bookIn, queueOf, renumberedQueue, renumberedRequest, takeQueue, type QueuedRequest } from './useOfflineQueue'
import type {
  Bookmark,
  BookRecords,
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
/** An earlier version: when a note, tags or a rating the server has not heard of were changed, as `notes:7` */
const formerPendingStore = createStore('leerio-pending', 'pending')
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
  const kept = await Promise.all(
    (bookmarks as [IDBValidKey, StoredBookmark[]][]).map(async ([id, list]): Promise<[IDBValidKey, unknown]> => {
      const marks = list.map(readBookmark).filter((b) => !b.deleted)
      return [id, await named(String(id), marks)]
    }),
  )
  return { notes, bookmarks: kept, quotes }
}

/** An entry of an earlier version: `serverId` is its number on the server, `dirty` says that the server has not heard */
interface FormerEntry extends SyncedEntry {
  serverId?: number
  dirty?: boolean
}

/** The server has named its entries of that time by their number and time: that number tells two names are one */
const FORMER_NAME = /^\d+ /
export const nameOf = (uid: string) => FORMER_NAME.exec(uid)?.[0] ?? uid

function readEntry<T extends SyncedEntry>(stored: T, made: string): T {
  if (!('serverId' in stored || 'dirty' in stored)) return stored
  const { serverId, dirty, ...entry } = stored as T & FormerEntry
  return {
    ...entry,
    uid: entry.uid ?? (serverId ? `${serverId} ${made}` : undefined),
    ...(dirty && { at: entry.at ?? Date.now() }),
  } as unknown as T
}
const readQuote = (quote: Quote) => readEntry(quote, quote.ts)
/** Earlier versions kept the server's numbers, of books and of collections: ours are times */
function readCollection(stored: Collection): Collection {
  const { uid, id, created } = stored
  const former = !uid && !('serverId' in stored) && id < Date.parse('2020-01-01')
  const col = former ? { ...stored, uid: `${id} ${created}` } : stored
  return { ...readEntry(col, created), books: col.books.map(String) }
}
const readRow = { quotes: readQuote, collections: readCollection } as Record<string, (row: unknown) => ListEntry>

/** How an entry of a list stands with the server of one account means nothing in a file */
const SERVER_SIDE = new Set(['base', 'seen', 'past', 'sent', 'at', 'told'])
const unsynced = <T extends SyncedEntry>(entry: T) =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => !SERVER_SIDE.has(key))) as unknown as T
const LISTS = ['quotes', 'collections']

function portable(store: string, value: unknown): unknown {
  if (LISTS.includes(store)) return unsynced(readRow[store]!(value))
  if (store === 'bookmarks') {
    return (value as StoredBookmark[])
      .map(readBookmark)
      .filter((b) => !b.deleted)
      .map(unsynced)
  }
  if (store === 'positions') return portablePlace(value as PlaybackPosition)
  return value
}

/** Books of the catalog the saved content is about: another server may know them by other numbers */
export async function exportBooks(): Promise<KnownBook[]> {
  return booksMet(await readAccountData())
}

export async function exportLocalData(): Promise<BackupData> {
  const data: BackupData = {}
  for (const [name, store] of Object.entries(backupStores)) {
    const rows = (await entries(store)).filter(([, value]) => !(value as SyncedEntry | undefined)?.deleted)
    data[name] = rows.map(([key, value]) => [String(key), portable(name, value)])
  }
  for (const row of data.bookmarks!) row[1] = await named(row[0], row[1] as Bookmark[])
  return data
}

/**
 * What was kept elsewhere, by the numbers of the server `from`, by those of the server here; `books` — what its own
 * numbers mean. Where nothing is known yet they become the numbers of here.
 */
export async function inNumbersOfHere<T extends AccountData>(data: T, books: KnownBook[], from: string | null = null) {
  const here = await numberedBooks()
  const isNew = !here.size && serverHere() === null
  if (isNew) goBy(from)
  const moved = isNew
    ? new Map<string, string>()
    : movedBooks(books, [...here.values()], !isSameServer(from, serverHere()))
  for (const book of books) {
    const id = moved.get(book.id) ?? book.id
    if (!here.has(id)) await idb.set(id, namedBook({ ...book, id }), booksStore)
  }
  return renumbered(data, moved) as T
}

/** What is here stays; texts, tags and bookmarks of the file are put next to it */
export async function importLocalData(data: BackupData): Promise<void> {
  for (const [name, store] of Object.entries(backupStores)) {
    const rows = (data[name] ?? []).map(([key, value]): [string, unknown] => [key, portable(name, value)])
    if (name === 'bookmarks') for (const row of rows) row[1] = fromElsewhere(row[1] as Bookmark[])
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
  if (a.uid && b.uid && nameOf(a.uid) === nameOf(b.uid)) return true
  if (!a.deleted !== !b.deleted || (a.seen && b.seen)) return false
  if ('name' in a) return 'name' in b && a.name.trim() === b.name.trim()
  return 'text' in b && a.text === b.text && a.book === b.book
}

/** The server knows the entry by its own name for it, if it knows it at all */
const uidOf = (here: SyncedEntry, added: SyncedEntry) => (here.seen ? here : added).uid

/** Entries added to a list: `join` puts together two that are one and the same */
async function addToList(store: Store, rows: Rows, join: (here: ListEntry, added: ListEntry) => ListEntry) {
  const read = store === quoteStore ? readRow.quotes! : readRow.collections!
  const here = (await entries(store)).map(([, entry]) => read(entry))
  for (const [, row] of rows) {
    const added = read(row)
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
export const LOCAL = 'localStorage'

/** Stores keyed by book. The rest hold one person's lists and settings as a whole. */
const byBook = new Set(['statuses', 'progress', 'positions', 'bookmarks', 'notes', 'tags', 'ratings'])

/** Catalog and uploaded books live on the server; fs: and lb: books live on the device */
export function isServerBook(bookId: string): boolean {
  return /^(\d+$|ub:)/.test(bookId) || isAbsentBook(bookId)
}

export function isCatalogBook(bookId: string): boolean {
  return /^\d+$/.test(bookId)
}

/** A folder with sound on the device: its name tells the same book after the app is installed again */
export const isFolderBook = (bookId: string) => bookId.startsWith('fs:')

/** Their files may be others on another device, or elsewhere in the order */
export const hasOwnFiles = (bookId: string) => isFolderBook(bookId) || isUploadedBook(bookId)

/** The server keeps what the listener writes about them. A book added from files (lb:) has no name to be found by. */
export const hasServerRecords = (bookId: string) => isCatalogBook(bookId) || isFolderBook(bookId)

/** What was done with the book is one person's, wherever its sound is */
export const isPersonal = (bookId: string) => isServerBook(bookId) || isFolderBook(bookId)

const belongsToAccount = (store: string, key: string) => !byBook.has(store) || isPersonal(key)

/** The last book played and the usual speed are one's own, whatever book it is */
function accountLocalKeys(): string[] {
  const byBook = [STORAGE.POSITION_PREFIX, STORAGE.BOOK_RATE_PREFIX]
  return Object.keys(localStorage).filter(
    (key) =>
      key === STORAGE.LAST_PLAYED ||
      key === STORAGE.DATA_EMAIL ||
      key === STORAGE.PLAYBACK_RATE ||
      byBook.some((prefix) => key.startsWith(prefix) && isPersonal(key.slice(prefix.length))),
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

/** `leaving` — the one whose requests to the server wait together with the rest */
export async function readAccountData(leaving?: string): Promise<AccountData> {
  await takeFormerPending()
  const data: AccountData = {}
  for (const [name, store] of Object.entries(personalStores)) {
    data[name] = (await entries(store)).filter(([key]) => belongsToAccount(name, String(key)))
  }
  data[LOCAL] = accountLocalKeys().map((key) => [key, localStorage.getItem(key)])
  if (leaving) data[QUEUE] = queueOf(leaving).map((request) => [request.id!, request])
  data[BOOKS] = (await booksMet(data)).map((book) => [book.id, book])
  data[SERVER] = [['', serverHere()]]
  return data
}

/** What an earlier version has not sent is marked as we do it */
async function takeFormerPending(rows?: AccountData[string]): Promise<void> {
  for (const [key, at] of rows ?? (await entries(formerPendingStore))) {
    const row = await get<Synced>(key, syncStore)
    if (row?.at === undefined) await idb.set(key, { ...row, at }, syncStore)
    if (!rows) await idb.del(key, formerPendingStore)
  }
}

// ── Numbers of books ──────────────────────────────────────────────

/** Books by which the numbers in the dump are understood on another server */
const BOOKS = 'books'
/** The one that gave them the numbers */
const SERVER = 'server'
/** Requests that have not reached it */
const QUEUE = 'queue'

/** A book of which no more than that is known, in the shape of the others */
const namedBook = (book: KnownBook): Book => ({
  ...deviceBook({ ...book, tracks: [] }),
  mp3_count: undefined,
  folder: book.folder,
  category: book.category ?? '',
  key: book.key,
})
const knownBook = ({ id, folder, title, author, category, key }: KnownBook): KnownBook => {
  return { id, folder, title, author, category, key }
}

async function readCatalog(): Promise<Book[]> {
  return (await get<Book[]>(CATALOG_KEY, booksStore)) ?? []
}

/** Until the server is known: an earlier version kept the catalog among the answers of the server only */
function answeredBooks(): Book[] {
  if (serverHere() !== null) return []
  const answers = useOfflineCache().values().flat() as (Book | null | undefined)[]
  return answers.flatMap((book) => (book?.id && book.folder ? [{ ...book, id: String(book.id) }] : []))
}

/** By number: as the catalog had it last, then as it was when it was opened, then as the server said */
async function numberedBooks(): Promise<Map<string, KnownBook>> {
  const rows = (await entries(booksStore)) as [IDBValidKey, Book | Book[]][]
  const met = rows.flatMap(([key, value]) => (key === CATALOG_KEY || !Array.isArray(value) ? value : []))
  const books = [...[...answeredBooks(), ...met].filter((book) => isServerBook(book.id)), ...(await readCatalog())]
  return new Map(books.map((book) => [book.id, knownBook(book)]))
}

/** The ones something in `data` is about */
async function booksMet(data: AccountData): Promise<KnownBook[]> {
  const about = new Set(Object.entries(data).flatMap(([name, rows]) => rows.flatMap((row) => numbersIn(name, row))))
  return [...(await numberedBooks()).values()].filter(({ id }) => about.has(id))
}

const PLACE_KEYS = [STORAGE.POSITION_PREFIX, STORAGE.BOOK_RATE_PREFIX]

function numbersIn(name: string, [key, value]: [IDBValidKey, unknown]): string[] {
  const id = String(key)
  if (name === 'quotes') return [(value as Quote).bookId ?? '']
  if (name === 'collections') return (value as Collection).books.map(String)
  if (name === 'synced') return [id.slice(id.indexOf(':') + 1)]
  if (name === QUEUE) return [bookIn(value as QueuedRequest)]
  if (id === STORAGE.LAST_PLAYED) return [(readJson(value as string) as { id?: string } | null)?.id ?? '']
  if (name === LOCAL)
    return PLACE_KEYS.filter((prefix) => id.startsWith(prefix)).map((prefix) => id.slice(prefix.length))
  return [id]
}

/** The same data with the numbers books have now. Two books that have become one are put together. */
function renumbered(data: AccountData, moved: Map<string, string>): AccountData {
  if (!moved.size) return data
  const now = (id: string) => moved.get(id) ?? id
  const books = <T extends { books: string[] } | undefined>(content: T): T =>
    content && { ...content, books: [...new Set(content.books.map((id) => now(String(id))))] }

  function row(name: string, [key, value]: [IDBValidKey, unknown]): [IDBValidKey, unknown] {
    const id = String(key)
    if (name === 'quotes') {
      const quote = value as Quote
      return [key, quote.bookId ? { ...quote, bookId: now(quote.bookId) } : quote]
    }
    if (name === 'collections') {
      const col = value as Collection
      const sent = col.sent && { ...col.sent, value: books(col.sent.value), from: books(col.sent.from) }
      return [key, { ...books(col), ...(col.base && { base: books(col.base) }), ...(sent && { sent }) }]
    }
    if (name === 'synced') {
      const at = id.indexOf(':') + 1
      return [id.slice(0, at) + now(id.slice(at)), value]
    }
    if (name === QUEUE) return [key, renumberedRequest(value as QueuedRequest, now)]
    if (name === LOCAL) {
      const prefix = PLACE_KEYS.find((p) => id.startsWith(p))
      if (prefix) return [prefix + now(id.slice(prefix.length)), value]
      const last = id === STORAGE.LAST_PLAYED && (readJson(value as string) as { id?: string } | null)
      return [key, last && last.id ? JSON.stringify({ ...last, id: now(last.id) }) : value]
    }
    return [byBook.has(name) ? now(id) : key, value]
  }

  const next: AccountData = {}
  for (const [name, rows] of Object.entries(data)) {
    const joined = new Map<IDBValidKey, unknown>()
    for (const [key, value] of rows.map((one) => row(name, one))) {
      joined.set(key, joined.has(key) && name !== LOCAL ? joinRow(name, joined.get(key), value) : value)
    }
    next[name] = [...joined]
  }
  return next
}

/** What is put in place of what is here: written down first, so that a killed app goes on with it */
const renumberStore = createStore('leerio-renumber', 'renumber')
interface Renumbering {
  data: AccountData
  server: string | null
  catalog: Book[]
  /** Numbers that mean other books now */
  former: string[]
  /** Books that are not in the catalog */
  others: Book[]
  /** Chapters of the books, by the new numbers */
  chapters: [string, Track[]][]
}

const numbering = <T>(work: () => Promise<T>) => exclusive('leerio-numbering', work)

/** Whether there was anything to finish */
export const finishRenumbering = () => numbering(putNumbers)

async function putNumbers(): Promise<boolean> {
  const unfinished = await get<Renumbering>('data', renumberStore)
  if (unfinished) {
    const { data, server, catalog, former, others, chapters } = unfinished
    for (const [name, store] of Object.entries(personalStores)) {
      const next = new Map((data[name] ?? []).map(([key, value]) => [String(key), [key, value] as const]))
      for (const key of await keys(store)) {
        if (belongsToAccount(name, String(key)) && !next.has(String(key))) await idb.del(key, store)
      }
      for (const [key, value] of next.values()) await idb.set(key, value, store)
    }
    // Answers under the former numbers are about other books now
    useOfflineCache().clear()
    const local = new Map(data[LOCAL] as [string, string][])
    for (const key of accountLocalKeys()) if (!local.has(key)) localStorage.removeItem(key)
    for (const [key, value] of local) localStorage.setItem(key, value)
    for (const id of former) await Promise.all([booksStore, trackMetaStore].map((store) => idb.del(id, store)))
    for (const book of others) await idb.set(book.id, book, booksStore)
    for (const [id, tracks] of chapters) await idb.set(id, tracks, trackMetaStore)
    await idb.set(CATALOG_KEY, catalog, booksStore)
    goBy(server)
    await idb.del('data', renumberStore)
  }
  const underWay = isNumberingUnderWay()
  if (underWay) endNumbering()
  return underWay || !!unfinished
}

type CatalogListener = (known: Map<string, KnownBook>, catalog: KnownBook[], another: boolean) => Promise<void>
const catalogListeners: CatalogListener[] = []
/** Runs when the whole catalog comes; the server may be `another` than the one that numbered the books `known` here */
export const onCatalog = (listener: CatalogListener) => void catalogListeners.push(listener)
async function tellListeners(...[known, catalog, another]: Parameters<CatalogListener>) {
  for (const follow of catalogListeners) await follow(known, catalog, another).catch(() => {}) // the next one tries again
}

const isAnother = (server: string | null) => serverHere() !== null && !isSameServer(serverHere(), server)

/**
 * Everything on this device goes by the numbers that `server` gives its `books`. The window may write nothing
 * meanwhile, and holds the former numbers after that. Returns the new number of each book that has one.
 */
export const renumber = (books: Book[], server: string | null): Promise<Map<string, string>> =>
  exclusive('leerio-records', () =>
    numbering(async () => {
      // Other windows write nothing from here on
      beginNumbering()
      leaveFormerWindows()
      try {
        const known = await numberedBooks()
        const another = isAnother(server)
        await tellListeners(known, books, another)
        const moved = movedBooks([...known.values()], books, another)
        const now = (id: string) => moved.get(id) ?? id
        const data = renumbered(await readAccountData(), moved)
        const aside = await numbersAside()
        const queue = renumberedQueue((id, account) => {
          const own = account === (sessionAccount() ?? '') ? undefined : aside.get(account)
          if (own?.withQueue) return id
          return own ? (movedBooks(own.books, books, another).get(id) ?? id) : now(id)
        })
        data[LOCAL]!.push([STORAGE.OFFLINE_QUEUE, queue])
        const chapters = await Promise.all(
          [...moved].map(async ([was, id]) => [id, await get<Track[]>(was, trackMetaStore)] as const),
        )
        const absent = [...moved]
          .filter(([, id]) => isAbsentBook(id))
          .map(([was, id]) => namedBook({ ...known.get(was)!, id }))
        const next: Renumbering = {
          data,
          server,
          catalog: books,
          former: [...moved.keys()],
          others: [...(await droppedFrom(books)).filter(({ id }) => !moved.has(id)), ...absent],
          chapters: chapters.filter((row): row is [string, Track[]] => !!row[1]),
        }
        await idb.set('data', next, renumberStore)
        await putNumbers().catch(() => {}) // the next start goes on with it
        return moved
      } catch (e) {
        if (isNumberingUnderWay()) endNumbering()
        throw e
      }
    }),
  )

/** Books of the last catalog that are not in this one: their numbers still say what they are */
async function droppedFrom(books: Book[]): Promise<Book[]> {
  const here = new Set(books.map(({ id }) => id))
  return [...answeredBooks(), ...(await readCatalog())].filter(({ id }) => !here.has(id))
}

interface Aside {
  books: KnownBook[]
  /** Its requests are put aside too: they get new numbers once it comes back */
  withQueue: boolean
}

/** What was put aside says what its numbers mean. Earlier versions did not write that down: they are those of here */
async function numbersAside(): Promise<Map<string, Aside>> {
  const aside = new Map<string, Aside>()
  for (const account of await stashedAccounts()) {
    const saved = (await readAccountStash(account))!
    if (!saved[BOOKS]) {
      saved[BOOKS] = (await booksMet(saved)).map((book) => [book.id, book])
      await writeAccountStash(account, saved)
    }
    aside.set(account, {
      books: saved[BOOKS].map(([, book]) => book as KnownBook),
      withQueue: QUEUE in saved,
    })
  }
  return aside
}

export async function clearAccountData(): Promise<void> {
  await numbersAside()
  await tellListeners(await numberedBooks(), [], false)
  for (const [name, store] of Object.entries(personalStores)) {
    for (const key of await keys(store)) if (belongsToAccount(name, String(key))) await idb.del(key, store)
  }
  // Answers of the server kept for offline are the leaving person's too; books added from files are the device's
  for (const key of await keys(booksStore)) if (!String(key).startsWith('lb:')) await idb.del(key, booksStore)
  const cached = Object.keys(localStorage).filter((key) => key.startsWith(STORAGE.CACHE_PREFIX))
  for (const key of [...accountLocalKeys(), ...cached]) localStorage.removeItem(key)
  // Nothing is left that goes by numbers
  goBy(null)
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
        (m.uid && b.uid && nameOf(m.uid) === nameOf(b.uid)) ||
        (isSameChapterOf(m, b) && m.time === b.time && !(m.seen && b.seen)),
    )
    const twin = list[at]
    if (twin) {
      const note = mergeText({ mine: twin.note, theirs: b.note }) ?? ''
      const { track, filename } = b.filename && !twin.filename ? b : twin
      const deleted = twin.deleted && b.deleted
      list[at] = { ...twin, ...b, id: twin.id, uid: uidOf(twin, b), track, filename, note, deleted }
    } else {
      list.push(list.some((m) => m.id === b.id) ? { ...b, id: Math.max(...list.map((m) => m.id)) + 1 } : b)
    }
  }
  return list
}

/** Put saved data next to what is here. Repeating it changes nothing. */
export async function addAccountData(saved: AccountData): Promise<void> {
  const data = await inNumbersOfHere(
    saved,
    (saved[BOOKS] ?? []).map(([, book]) => book as KnownBook),
    saved[SERVER]?.[0]?.[1] as string | null | undefined,
  )
  if (data.pending) await takeFormerPending(data.pending)
  takeQueue((data[QUEUE] ?? []).map(([, request]) => request as QueuedRequest))
  for (const [name, store] of Object.entries(personalStores)) {
    const rows = data[name] ?? []
    if (LISTS.includes(name)) {
      await addToList(store, rows, (here, saved) => ({ ...here, ...saved }) as ListEntry)
      continue
    }
    for (const [key, value] of rows) {
      const mine = await get(key, store)
      await idb.set(key, mine === undefined ? value : joinRow(name, mine, value), store)
    }
  }
  for (const [name, value] of data[LOCAL] ?? []) {
    const key = String(name)
    const mine = localStorage.getItem(key)
    if (mine === null || updatedAt(readJson(value as string)) > updatedAt(readJson(mine))) {
      localStorage.setItem(key, value as string)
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
  const known = Object.entries(data).filter(([name]) => name !== 'synced' && name !== QUEUE)
  const rows = known.map(([name, list]): [string, AccountData[string]] => {
    const kept = list.filter(([, value]) => !(value as SyncedEntry | null)?.deleted)
    return [name, name === 'pending' ? [] : kept.map(([key, value]) => [key, portable(name, value)])]
  })
  return Object.fromEntries(rows)
}

export const readAccountStash = (account: string) => get<AccountData>(account, stashStore)
export const stashedAccounts = async () => (await keys(stashStore)).map(String)
export const writeAccountStash = (account: string, data: AccountData) => idb.set(account, data, stashStore)
export const deleteAccountStash = (account: string) => idb.del(account, stashStore)

/** Earlier versions kept the server's rows as they came: `track_index`/`position` instead of ours */
type StoredBookmark = Bookmark | FormerBookmark
interface FormerBookmark {
  id: number
  track_index: number
  position: number
  note: string
  created_at: string
}

function readBookmark(b: StoredBookmark): Bookmark {
  if ('track_index' in b) {
    const { id, track_index: track, position: time, note, created_at: ts } = b
    return { id, uid: `${id} ${ts}`, track, time, note, base: note, ts }
  }
  // Without `base` it is of an earlier version too: `dirty` said there that the server has another note
  const known = 'serverId' in b && !('base' in b || 'dirty' in b)
  return readEntry(known ? { ...b, base: b.note } : b, b.ts)
}

const MADE_WITHIN_MS = 1000
/** From another device a bookmark comes, and gets its number in the list, later than it was made */
export const isMadeHere = ({ id, ts }: Bookmark) => Math.abs(id - Date.parse(ts)) < MADE_WITHIN_MS

/** The numbers of the chapters are of another device, it may be */
const fromElsewhere = (marks: Bookmark[]) => marks.map((b) => ({ ...b, filename: b.filename ?? null }))

/** Bookmarks of earlier versions have only the number of the chapter: which one it is, the device that made them knows */
async function named(bookId: string, marks: Bookmark[]): Promise<Bookmark[]> {
  const isNameless = (b: Bookmark) => b.filename === undefined && isMadeHere(b)
  if (!hasOwnFiles(bookId) || !marks.some(isNameless)) return marks
  const tracks = isFolderBook(bookId)
    ? useFileScanner().getFsBook(bookId)?.tracks
    : await get<Track[]>(bookId, trackMetaStore)
  const names = ownNames(tracks ?? [])
  return marks.map((b) => (isNameless(b) && names[b.track] ? { ...b, filename: names[b.track] } : b))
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

  /** A book marked as finished stays so, wherever it is opened */
  async function setProgress(bookId: string, percent: number): Promise<void> {
    await set(bookId, (await getRecord('statuses', bookId)) === 'done' ? 100 : percent, progressStore)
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

  /** The player saves to both storages, each may refuse */
  async function getPositions(): Promise<Record<string, PlaybackPosition>> {
    const all = (await entries(positionStore)) as [IDBValidKey, PlaybackPosition][]
    const places = Object.fromEntries(all.map(([bookId, place]) => [String(bookId), place]))
    for (const key of Object.keys(localStorage).filter((key) => key.startsWith(STORAGE.POSITION_PREFIX))) {
      const bookId = key.slice(STORAGE.POSITION_PREFIX.length)
      const place = readJson(localStorage.getItem(key)) as PlaybackPosition | null
      if (place && (!places[bookId] || updatedAt(place) > updatedAt(places[bookId]))) places[bookId] = place
    }
    return places
  }

  async function setPosition(bookId: string, pos: PlaybackPosition): Promise<void> {
    await set(bookId, pos, positionStore)
  }

  // ── Bookmarks ────────────────────────────────────────────────
  /** Everything stored, deletions the server has not confirmed included */
  async function storedBookmarks(bookId: string): Promise<Bookmark[]> {
    return named(bookId, ((await get<StoredBookmark[]>(bookId, bookmarkStore)) ?? []).map(readBookmark))
  }

  async function getBookmarks(bookId: string): Promise<Bookmark[]> {
    return (await storedBookmarks(bookId)).filter((b) => !b.deleted)
  }

  /** Of all books, each with its book */
  async function storedMarks(): Promise<BookBookmark[]> {
    const all = (await entries(bookmarkStore)) as [IDBValidKey, StoredBookmark[]][]
    const marksOf = async (bookId: string, list: StoredBookmark[]) =>
      (await named(bookId, list.map(readBookmark))).map((b) => ({ ...b, bookId }))
    return (await Promise.all(all.map(([key, list]) => marksOf(String(key), list)))).flat()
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
   * the chapter that followed. `files`, in the new order, where places have their names: a place that came from
   * the server may already be by that order. `before`, the names of the former ones. Returns the way back.
   */
  async function moveChapters(
    bookId: string,
    order: number[],
    files: string[] = [],
    before?: string[],
  ): Promise<() => Promise<void>> {
    const inFolder = isFolderBook(bookId) ? before : undefined
    const placeOf = new Map(order.map((from, to) => [from, to]))
    function movedPlace(place: PlaybackPosition): PlaybackPosition {
      const { filename, finished, former } = place
      const was = inFolder
        ? chapterHere(
            place,
            inFolder.map((name) => ({ filename: name })),
          )
        : place.track_index
      // In a chapter this device never had: it still waits for its file
      if (was === undefined && !files.includes(filename!)) return place
      const next = [...placeOf.keys()].filter((index) => index > was!).sort((a, b) => a - b)[0]
      const named = filename && files.includes(filename) ? files.indexOf(filename) : undefined
      // In a folder another file may have the name now
      const now = inFolder?.includes(filename!) ? placeOf.get(was!) : (named ?? placeOf.get(was!))
      const left = former && { former: { ...former, ...movedPlace(former) } }
      // The file may come back to the folder: the place waits for it, unless another one would be taken for it
      const waiting = { ...place, filename: filename || inFolder?.[was!], ...left }
      const isTaken = () =>
        chapterHere(
          waiting,
          files.map((name) => ({ filename: name })),
        ) !== undefined
      if (inFolder && now === undefined && !isTaken()) return waiting
      const track_index = now ?? placeOf.get(next ?? -1) ?? 0
      const moved = {
        ...place,
        track_index,
        ...(inFolder && { filename: files[track_index] }),
        ...(now === undefined && { position: 0, filename: files[track_index] }),
        ...left,
      }
      // Chapters added after the end: the book goes on
      return finished && moved.track_index !== order.length - 1 ? { ...moved, finished: false } : moved
    }
    function movedByNumber(mark: Bookmark): Bookmark | undefined {
      const track = placeOf.get(mark.track)
      return track === mark.track ? mark : track === undefined ? undefined : { ...mark, track }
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
        const newest = Math.max(Date.now(), ...bookmarks.map(({ id }) => id))
        const moved = before ? marksAfter(order, files, before, !!inFolder) : movedByNumber
        await set(
          bookId,
          bookmarks.flatMap((b, i): Bookmark[] => {
            const next = moved(b)
            const isKnown = b.seen || b.sent
            if (next === b) return [b]
            // The server is still to hear that it is gone
            if (!next || b.deleted) return isKnown ? [{ ...b, deleted: true }] : []
            // Of a bookmark the server has, only the name may be added: another chapter makes it another bookmark
            if (!isKnown || (!b.filename && next.track === b.track)) return [next]
            const { track, filename, time, note, ts } = next
            return [
              { ...b, deleted: true },
              { id: newest + i + 1, track, filename, time, note, ts },
            ]
          }),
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
    await takeFormerPending()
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
      // The server is still to delete what it has of a folder; a book of its own it has deleted itself
      ...(isFolderBook(bookId) ? [] : kinds.map((kind) => del(`${kind}:${bookId}`, syncStore))),
    ])
    localStorage.removeItem(`${STORAGE.BOOK_RATE_PREFIX}${bookId}`)
    if ((readJson(localStorage.getItem(STORAGE.LAST_PLAYED)) as { id?: string } | null)?.id === bookId) {
      localStorage.removeItem(STORAGE.LAST_PLAYED)
    }
  }

  // ── Quotes and collections ───────────────────────────────────
  /** With the ones deleted here that the server still has to delete */
  async function storedQuotes(): Promise<Quote[]> {
    return ((await entries(quoteStore)) as [IDBValidKey, Quote][]).map(([, v]) => readQuote(v))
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
    return ((await entries(collectionStore)) as [IDBValidKey, Collection][]).map(([, v]) => readCollection(v))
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
    return readCatalog()
  }

  /** The whole catalog of `server`. False: some books have other numbers there, nothing is taken before `renumber` */
  const setBooks = (books: Book[], server: string | null): Promise<boolean> =>
    tracked(
      exclusive('leerio-records', async () => {
        assertOwnData()
        const known = await numberedBooks()
        const another = isAnother(server)
        if (movedBooks([...known.values()], books, another).size) return false
        await tellListeners(known, books, another)
        await numbersAside()
        for (const book of await droppedFrom(books)) await set(book.id, book, booksStore)
        await set(CATALOG_KEY, books, booksStore)
        return true
      }),
    )

  /**
   * A server book that was opened or listened to, a book of a restored backup: neither is in the public catalog.
   * False: here the number is another book's.
   */
  async function rememberBook(book: Book): Promise<boolean> {
    const known = isCatalogBook(book.id) ? (await numberedBooks()).get(book.id) : undefined
    if (known?.folder && book.folder && !maySame(known, book)) return false
    // A copy without Vue's proxies, which IndexedDB refuses
    await set(book.id, JSON.parse(JSON.stringify(book)), booksStore)
    return true
  }

  const hasAbsentBooks = async () => (await keys(booksStore)).some((id) => isAbsentBook(String(id)))

  async function getSeenBook(bookId: string): Promise<Book | undefined> {
    return (await get<Book>(bookId, booksStore)) ?? (await readCatalog()).find(({ id }) => id === bookId)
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
    hasAbsentBooks,
    getSeenBook,
    getKnownBooks,
    // Settings
    getSettings,
    setSettings,
  }
}
