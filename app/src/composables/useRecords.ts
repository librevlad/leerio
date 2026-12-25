/**
 * What a listener keeps about books: a status, a note, tags and a rating of each book, quotes and collections.
 *
 * The device's copy is the one the screens read. `syncRecords` brings it together with the server's: what both
 * had last time is kept beside it, so a change made on either side is known (utils/merge). Only catalog books are
 * known to the server: records of a book kept on the device stay with it.
 */
import { ref } from 'vue'
import { api } from '../api'
import type {
  BookRecords,
  Collection,
  CollectionContent,
  Quote,
  ServerCollection,
  ServerQuote,
  SyncedEntry,
} from '../types'
import { mergeList, mergeText, mergeValue, same, type Versions } from '../utils/merge'
import { timeOf } from '../utils/serverTime'
import { tracked } from '../utils/sessionAccount'
import { useAuth } from './useAuth'
import { isCatalogBook } from './useBookmarks'
import { useLocalData } from './useLocalData'
import { useNetwork } from './useNetwork'

/** Grows with every change, made here or brought by a sync: what is on the screen is to be read again */
const version = ref(0)

/** The statuses here are the server's too: what a list of books brought before may be older */
const statusesSynced = ref(false)

const local = useLocalData()

// ── A status, a note, tags, a rating ───────────────────────────────────────

interface BookRecordApi<T> {
  /** With the time of the last change where one value has to win */
  pull: () => Promise<Record<string, { value: T; updated?: string }>>
  push: (bookId: string, value: T | undefined) => Promise<unknown>
  merge: (versions: Versions<T>, mineIsNewer: boolean) => T | undefined
}

const valuesOf = <T>(map: Record<string, T>) =>
  Object.fromEntries(Object.entries(map).map(([bookId, value]) => [bookId, { value }]))

const bookRecords: { [K in keyof BookRecords]: BookRecordApi<BookRecords[K]> } = {
  statuses: {
    pull: async () => {
      const rows: Record<string, { value: string; updated?: string }> = {}
      for (const [bookId, { status, updated }] of Object.entries(await api.getAllBookStatuses())) {
        if (status) rows[bookId] = { value: status, updated }
      }
      return rows
    },
    push: (bookId, status) => (status ? api.setBookStatus(bookId, status) : api.removeBookStatus(bookId)),
    merge: mergeValue,
  },
  notes: {
    pull: async () => valuesOf(await api.getAllNotesMap()),
    push: (bookId, note) => (note ? api.setNote(bookId, note) : api.deleteNote(bookId)),
    merge: mergeText,
  },
  tags: {
    pull: async () => valuesOf(await api.getAllTagsMap()),
    push: (bookId, tags) => api.setTags(bookId, tags ?? []),
    merge: (versions) => {
      const tags = mergeList(versions)
      return tags.length ? tags : undefined
    },
  },
  ratings: {
    pull: async () => {
      const rows = Object.entries(await api.getAllRatingsMap())
      return Object.fromEntries(rows.map(([bookId, { rating, updated }]) => [bookId, { value: rating, updated }]))
    },
    push: (bookId, rating) => api.setRating(bookId, rating ?? 0),
    merge: mergeValue,
  },
}

async function syncBookRecords<K extends keyof BookRecords>(kind: K) {
  const { pull, push, merge } = bookRecords[kind]
  const server = await pull()
  const here = await local.getRecords(kind)
  const rows = await local.getSyncRows(kind)
  const books = new Set([...Object.keys(server), ...rows.keys(), ...Object.keys(here).filter(isCatalogBook)])
  for (const bookId of books) {
    const mine = here[bookId]
    const theirs = server[bookId]?.value
    const row = rows.get(bookId)
    const mineIsNewer = (row?.at ?? 0) > timeOf(server[bookId]?.updated)
    const merged = merge({ base: row?.base, mine, theirs }, mineIsNewer)
    try {
      if (!same(merged, theirs)) await push(bookId, merged)
      if (same(await local.getRecord(kind, bookId), mine)) {
        if (!same(merged, mine)) await local.setRecord(kind, bookId, merged)
        if (!same(row, { base: merged })) await local.setBase(kind, bookId, merged)
      } else if (same(merged, mine)) {
        // Changed here while the server was answering: that goes with the next sync
        await local.setBase(kind, bookId, merged)
        await local.markChanged(kind, bookId)
      }
    } catch {
      /* the next sync tries again */
    }
  }
}

// ── Quotes, collections ──────────────────────────────────────────

interface ListApi<T extends SyncedEntry<C>, Row extends { id: number }, C> {
  stored: () => Promise<T[]>
  save: (entry: T) => Promise<void>
  drop: (id: number) => Promise<void>
  pull: () => Promise<Row[]>
  create: (content: C, entry: T) => Promise<{ id: number }>
  update: (id: number, content: C) => Promise<unknown>
  remove: (id: number) => Promise<unknown>
  /** An entry without `serverId` and a row that are one and the same */
  same: (entry: T, row: Row) => boolean
  /** What can be changed, and what the server keeps of it */
  contentOf: (entry: T) => C
  contentOfRow: (row: Row) => C
  withContent: (entry: T, content: C) => T
  merge: (entry: T, row: Row) => Promise<C>
  fromRow: (row: Row) => T
}

const quoteApi: ListApi<Quote, ServerQuote, string> = {
  stored: local.storedQuotes,
  save: local.saveQuote,
  drop: local.deleteQuote,
  pull: () => api.getQuotes(),
  create: (text, { book, author, bookId }) =>
    api.addQuote({ text, book, author, book_id: bookId && isCatalogBook(bookId) ? Number(bookId) : null }),
  update: (id, text) => api.updateQuote(id, text),
  remove: (id) => api.deleteQuote(id),
  same: (quote, row) => quote.text === row.text && quote.book === row.book,
  contentOf: (quote) => quote.text,
  contentOfRow: (row) => row.text,
  withContent: (quote, text) => ({ ...quote, text }),
  /** Changed differently on two devices, it becomes two quotes */
  async merge({ text, book, author, ts, bookId, base }, row) {
    const merged = mergeValue({ base, mine: text, theirs: row.text }, false)!
    if (merged !== text && text !== base) {
      const twice = (await local.getQuotes()).filter((q) => q.text === text && q.book === book).length > 1
      if (!twice) await local.addQuote({ text, book, author, ts, bookId })
    }
    return merged
  },
  fromRow: (row) => ({
    id: row.id,
    text: row.text,
    book: row.book,
    author: row.author,
    ts: row.ts,
    bookId: row.book_id ? String(row.book_id) : undefined,
  }),
}

const collectionApi: ListApi<Collection, ServerCollection, CollectionContent> = {
  stored: local.storedCollections,
  save: local.saveCollection,
  drop: local.deleteCollection,
  pull: () => api.getCollections(),
  create: ({ name, books, description }) => api.createCollection(name, books.map(Number), description),
  update: (id, { name, books, description }) => api.updateCollection(id, name, books.map(Number), description),
  remove: (id) => api.deleteCollection(id),
  // Earlier versions kept the server's id as their own
  same: (col, row) => col.id === row.id || col.name.trim() === row.name.trim(),
  contentOf: ({ name, description, books }) => ({ name, description, books: books.filter(isCatalogBook) }),
  contentOfRow: ({ name, description, books }) => ({ name, description, books: books.map(String) }),
  withContent(col, content) {
    const books = [...content.books]
    // Books of this device stay where they stood among the others
    col.books.forEach((id, i) => isCatalogBook(id) || books.splice(i, 0, id))
    return { ...col, ...content, books }
  },
  async merge(col, row) {
    const mine = this.contentOf(col)
    const theirs = this.contentOfRow(row)
    const newer = (col.at ?? 0) > timeOf(row.updated)
    const one = (key: 'name' | 'description') =>
      mergeValue({ base: col.base?.[key], mine: mine[key], theirs: theirs[key] }, newer) ?? ''
    return {
      name: one('name'),
      description: one('description'),
      books: mergeList({ base: col.base?.books, mine: mine.books, theirs: theirs.books }),
    }
  },
  fromRow: (row) => ({ id: row.id, ...collectionApi.contentOfRow(row), created: row.created_at }),
}

async function syncList<T extends SyncedEntry<C>, Row extends { id: number }, C>(list: ListApi<T, Row, C>) {
  const rows = await list.pull()
  const taken = new Set<number>()

  /** Both sides have `base` now, unless the listener changed the entry while the server was answering */
  async function settle(entry: T, serverId: number, base: C) {
    const now = (await list.stored()).find((e) => e.id === entry.id)
    const before = list.contentOf(entry)
    if (!now) {
      await list.save({ ...entry, serverId, base, deleted: true })
    } else if (now.deleted === entry.deleted && same(list.contentOf(now), before)) {
      await list.save({ ...list.withContent(now, base), serverId, base, at: undefined, deleted: undefined })
    } else {
      await list.save({ ...now, serverId, base: same(before, base) ? base : entry.base })
    }
  }

  async function sync(entry: T, row: Row | undefined) {
    const mine = list.contentOf(entry)
    if (!row) {
      const untouched = entry.serverId && same(mine, entry.base)
      if (entry.deleted || untouched) await list.drop(entry.id)
      else await settle(entry, (await list.create(mine, entry)).id, mine)
      return
    }
    const theirs = list.contentOfRow(row)
    if (entry.deleted && same(theirs, entry.base)) {
      await list.remove(row.id)
      await list.drop(entry.id)
      return
    }
    const merged = entry.deleted ? theirs : await list.merge(entry, row)
    if (!same(merged, theirs)) await list.update(row.id, merged)
    await settle(entry, row.id, merged)
  }

  // Known rows first, so an entry equal to another one is not mistaken for it
  const entries = (await list.stored()).sort((a, b) => Number(!a.serverId) - Number(!b.serverId))
  for (const entry of entries) {
    const row = rows.find((r) => !taken.has(r.id) && (entry.serverId ? r.id === entry.serverId : list.same(entry, r)))
    if (row) taken.add(row.id)
    await sync(entry, row).catch(() => {}) // the next sync tries again
  }
  for (const row of rows) {
    if (!taken.has(row.id)) await list.save({ ...list.fromRow(row), serverId: row.id, base: list.contentOfRow(row) })
  }
}

// ── Sync ─────────────────────────────────────────────────────────

const syncs = {
  statuses: () => syncBookRecords('statuses').then(() => void (statusesSynced.value = true)),
  notes: () => syncBookRecords('notes'),
  tags: () => syncBookRecords('tags'),
  ratings: () => syncBookRecords('ratings'),
  quotes: () => syncList(quoteApi),
  collections: () => syncList(collectionApi),
}
type Kind = keyof typeof syncs
const ALL_KINDS = Object.keys(syncs) as Kind[]

/** One after another: two at once would send a new entry twice */
let running: Promise<void> = Promise.resolve()

export function syncRecords(kinds: Kind[] = ALL_KINDS): Promise<void> {
  running = running.then(async () => {
    const { isLoggedIn } = useAuth()
    const { isOnline } = useNetwork()
    for (const kind of kinds) {
      if (!isLoggedIn.value || !isOnline.value) return
      await syncs[kind]().catch(() => {}) // no answer: the marks wait for the next sync
    }
    version.value++
  })
  return tracked(running)
}

// ── Changes ──────────────────────────────────────────────────────

function changed(kind: Kind) {
  version.value++
  void syncRecords([kind])
}

async function writeBookRecord<K extends keyof BookRecords>(kind: K, bookId: string, value: BookRecords[K]) {
  if (isCatalogBook(bookId)) await local.markChanged(kind, bookId)
  await local.setRecord(kind, bookId, value)
}

/** An empty value deletes the record */
async function saveBookRecord<K extends keyof BookRecords>(kind: K, bookId: string, value: BookRecords[K]) {
  await writeBookRecord(kind, bookId, value)
  version.value++
  if (isCatalogBook(bookId)) void syncRecords([kind])
}

async function renameTagEverywhere(from: string, to: string) {
  for (const [bookId, tags] of Object.entries(await local.getRecords('tags'))) {
    if (!tags.includes(from)) continue
    const next = tags.map((tag) => (tag === from ? to : tag)).filter(Boolean)
    await writeBookRecord('tags', bookId, [...new Set(next)])
  }
  changed('tags')
}

/** `to` empty: the tag is taken off every book */
const renameTag = (from: string, to: string) => tracked(renameTagEverywhere(from, to))

async function removeEntry<T extends SyncedEntry<C>, Row extends { id: number }, C>(
  list: ListApi<T, Row, C>,
  entry: T,
) {
  const now = (await list.stored()).find((e) => e.id === entry.id)
  if (now?.serverId) await list.save({ ...now, deleted: true })
  else await list.drop(entry.id)
}

async function addQuote(quote: Omit<Quote, keyof SyncedEntry>) {
  await local.addQuote(quote)
  changed('quotes')
}

async function editQuote(id: number, text: string) {
  const now = (await local.storedQuotes()).find((q) => q.id === id)
  if (now) await local.saveQuote({ ...now, text, at: Date.now() })
  changed('quotes')
}

async function removeQuote(quote: Quote) {
  await removeEntry(quoteApi, quote)
  changed('quotes')
}

async function addCollection(name: string, books: string[] = []): Promise<Collection> {
  const ids = (await local.storedCollections()).map((c) => c.id + 1)
  // A copy: IndexedDB refuses the reactive lists of the screens
  const col = {
    id: Math.max(Date.now(), ...ids),
    name,
    books: [...books],
    description: '',
    created: new Date().toISOString(),
  }
  await local.saveCollection(col)
  changed('collections')
  return col
}

async function editCollection(id: number, patch: Partial<Pick<Collection, 'name' | 'description' | 'books'>>) {
  const now = (await local.storedCollections()).find((c) => c.id === id)
  if (now) await local.saveCollection({ ...now, ...patch, books: [...(patch.books ?? now.books)], at: Date.now() })
  changed('collections')
}

async function removeCollection(col: Collection) {
  await removeEntry(collectionApi, col)
  changed('collections')
}

/**
 * The book is deleted: its place, bookmarks, note, tags, rating and status go, collections are left without it.
 * A quote is the listener's own text: it stays under the book's name, only the link is gone.
 */
async function forgetBook(bookId: string) {
  await local.forgetBook(bookId)
  for (const quote of await local.storedQuotes()) {
    if (quote.bookId === bookId) await local.saveQuote({ ...quote, bookId: undefined })
  }
  for (const { id, books } of await local.getCollections()) {
    if (books.includes(bookId)) await editCollection(id, { books: books.filter((other) => other !== bookId) })
  }
  version.value++
}

export function useRecords() {
  return {
    version,
    statusesSynced,
    getBookRecord: local.getRecord,
    getBookRecords: local.getRecords,
    saveBookRecord,
    renameTag,
    getQuotes: local.getQuotes,
    addQuote,
    editQuote,
    removeQuote,
    getCollections: local.getCollections,
    addCollection,
    editCollection,
    removeCollection,
    forgetBook,
  }
}
