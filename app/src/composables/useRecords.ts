/**
 * What a listener writes about books: a note, tags and a rating of each book, quotes and collections.
 *
 * The device's copy is the one the screens read. What the server has not confirmed stays marked, `syncRecords`
 * sends it and takes what changed elsewhere. Only catalog books are known to the server: records of a book kept
 * on the device stay with it.
 */
import { ref } from 'vue'
import { api } from '../api'
import type { BookRecords, Collection, Quote, ServerCollection, ServerQuote, SyncedEntry } from '../types'
import { tracked } from '../utils/sessionAccount'
import { useAuth } from './useAuth'
import { isCatalogBook } from './useBookmarks'
import { useLocalData } from './useLocalData'
import { useNetwork } from './useNetwork'

/** Grows with every change, made here or brought by a sync: what is on the screen is to be read again */
const version = ref(0)

const local = useLocalData()

// ── A note, tags, a rating ───────────────────────────────────────

interface BookRecordApi<T> {
  pull: () => Promise<Record<string, T>>
  push: (bookId: string, value: T | undefined) => Promise<unknown>
}

const bookRecords: { [K in keyof BookRecords]: BookRecordApi<BookRecords[K]> } = {
  notes: {
    pull: () => api.getAllNotesMap(),
    push: (bookId, note) => (note ? api.setNote(bookId, note) : api.deleteNote(bookId)),
  },
  tags: { pull: () => api.getAllTagsMap(), push: (bookId, tags) => api.setTags(bookId, tags ?? []) },
  ratings: { pull: () => api.getAllRatingsMap(), push: (bookId, rating) => api.setRating(bookId, rating ?? 0) },
}

async function syncBookRecords<K extends keyof BookRecords>(kind: K) {
  const { pull, push } = bookRecords[kind]
  const server = await pull()
  const changed = await local.getPending(kind)
  for (const [bookId, at] of changed) {
    try {
      await push(bookId, await local.getRecord(kind, bookId))
      await local.clearPending(kind, bookId, at)
    } catch {
      /* the next sync tries again */
    }
  }
  const mine = await local.getRecords(kind)
  const fresh = new Set([...changed.keys(), ...(await local.getPending(kind)).keys()])
  for (const bookId of new Set([...Object.keys(server), ...Object.keys(mine).filter(isCatalogBook)])) {
    if (!fresh.has(bookId)) await local.setRecord(kind, bookId, server[bookId])
  }
}

// ── Quotes, collections ──────────────────────────────────────────

interface ListApi<T extends SyncedEntry, Row extends { id: number }> {
  stored: () => Promise<T[]>
  save: (entry: T) => Promise<void>
  drop: (id: number) => Promise<void>
  pull: () => Promise<Row[]>
  create: (entry: T) => Promise<{ id: number }>
  update: (id: number, entry: T) => Promise<unknown>
  remove: (id: number) => Promise<unknown>
  /** An entry without `serverId` and a row that are one and the same */
  same: (entry: T, row: Row) => boolean
  fromServer: (row: Row, entry?: T) => T
}

const onServer = (books: string[]) => books.filter(isCatalogBook).map(Number)

const quoteApi: ListApi<Quote, ServerQuote> = {
  stored: local.storedQuotes,
  save: local.saveQuote,
  drop: local.deleteQuote,
  pull: () => api.getQuotes(),
  create: ({ text, book, author, bookId }) =>
    api.addQuote({ text, book, author, book_id: bookId && isCatalogBook(bookId) ? Number(bookId) : null }),
  update: (id, quote) => api.updateQuote(id, quote.text),
  remove: (id) => api.deleteQuote(id),
  same: (quote, row) => quote.text === row.text && quote.book === row.book,
  fromServer: (row, quote) => ({
    id: quote?.id ?? row.id,
    text: row.text,
    book: row.book,
    author: row.author,
    ts: quote?.ts ?? row.ts,
    bookId: row.book_id ? String(row.book_id) : quote?.bookId,
  }),
}

const collectionApi: ListApi<Collection, ServerCollection> = {
  stored: local.storedCollections,
  save: local.saveCollection,
  drop: local.deleteCollection,
  pull: () => api.getCollections(),
  create: (col) => api.createCollection(col.name, onServer(col.books), col.description),
  update: (id, col) => api.updateCollection(id, col.name, onServer(col.books), col.description),
  remove: (id) => api.deleteCollection(id),
  // Earlier versions kept the server's id as their own; the answer to a creation may have been lost
  same: (col, row) => col.id === row.id || (col.name === row.name && String(onServer(col.books)) === String(row.books)),
  fromServer: (row, col) => {
    const books = row.books.map(String)
    // The order of catalog books is the server's; books it does not know keep their places among them
    const kept = (col?.books ?? []).flatMap((id) => (isCatalogBook(id) ? (books.shift() ?? []) : id))
    return {
      id: col?.id ?? row.id,
      name: row.name,
      description: row.description,
      created: row.created_at,
      books: [...kept, ...books],
    }
  },
}

async function syncList<T extends SyncedEntry, Row extends { id: number }>(list: ListApi<T, Row>) {
  const rows = await list.pull()
  const taken = new Set<number>()

  /** `next` takes the place of `entry`, unless the listener changed it while the server was answering */
  async function settle(entry: T, serverId: number, next: T) {
    const now = (await list.stored()).find((e) => e.id === entry.id)
    if (!now) await list.save({ ...entry, serverId, deleted: true })
    else await list.save(JSON.stringify(now) === JSON.stringify(entry) ? { ...next, serverId } : { ...now, serverId })
  }

  // Known rows first, so an entry equal to another one is not mistaken for it
  const entries = (await list.stored()).sort((a, b) => Number(!a.serverId) - Number(!b.serverId))
  for (const entry of entries) {
    const row = rows.find((r) => !taken.has(r.id) && (entry.serverId ? r.id === entry.serverId : list.same(entry, r)))
    if (row) taken.add(row.id)
    try {
      if (entry.deleted || (entry.serverId && !row)) {
        if (row) await list.remove(row.id)
        await list.drop(entry.id)
      } else if (!row) {
        await settle(entry, (await list.create(entry)).id, { ...entry, dirty: undefined })
      } else if (entry.dirty) {
        await list.update(row.id, entry)
        await settle(entry, row.id, { ...entry, dirty: undefined })
      } else {
        await settle(entry, row.id, list.fromServer(row, entry))
      }
    } catch {
      /* the next sync tries again */
    }
  }
  for (const row of rows) if (!taken.has(row.id)) await list.save({ ...list.fromServer(row), serverId: row.id })
}

// ── Sync ─────────────────────────────────────────────────────────

const syncs = {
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
  if (isCatalogBook(bookId)) await local.markPending(kind, bookId)
  await local.setRecord(kind, bookId, value)
}

/** An empty value deletes the record */
async function saveBookRecord<K extends keyof BookRecords>(kind: K, bookId: string, value: BookRecords[K]) {
  await writeBookRecord(kind, bookId, value)
  changed(kind)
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

async function removeEntry<T extends SyncedEntry, Row extends { id: number }>(list: ListApi<T, Row>, entry: T) {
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
  if (now) await local.saveQuote({ ...now, text, dirty: true })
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
  if (now) await local.saveCollection({ ...now, ...patch, books: [...(patch.books ?? now.books)], dirty: true })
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
