/**
 * What a listener keeps about books: a status, a note, tags, a rating and progress of each book; bookmarks,
 * quotes and collections.
 *
 * The device's copy is the one the screens read. `syncRecords` brings it together with the server's: what both
 * had last time is kept beside it, so a change made on either side is known (utils/merge). A record the server
 * does not have, or has as it was before, is a deletion or a change only if the server says so: it may be another
 * server, or an old copy of its database. Only catalog books are known to the server: records of a book kept on
 * the device stay with it.
 */
import { ref } from 'vue'
import { api } from '../api'
import type {
  BookRecords,
  Collection,
  CollectionContent,
  Quote,
  ServerBookmark,
  ServerChange,
  ServerCollection,
  ServerQuote,
  Synced,
  SyncedEntry,
} from '../types'
import { ApiError } from '../utils/apiError'
import { exclusive } from '../utils/exclusive'
import { merge, mergeList, mergeProgress, mergeText, mergeValue, same, type Versions } from '../utils/merge'
import { timeOf } from '../utils/serverTime'
import { tracked } from '../utils/sessionAccount'
import { useAuth } from './useAuth'
import { isCatalogBook, useLocalData, type BookBookmark } from './useLocalData'
import { useNetwork } from './useNetwork'

/** Grows with every change, made here or brought by a sync: what is on the screen is to be read again */
const version = ref(0)

/** The records were changed in the storage itself */
export function recordsChanged() {
  version.value++
}

/** The statuses here are the server's too: what a list of books brought before may be older */
const statusesSynced = ref(false)

const local = useLocalData()

/** Nothing else changes the records between what is read and what is written after it */
const inTurn = <T>(work: () => Promise<T>) => exclusive('leerio-records', work)

const newUid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

// ── The server's side ──────────────────────────────────────────────

/** Of one kind of records; `known` is false for a server of an earlier version, which tells nothing */
interface Changes {
  known: boolean
  /** What to add to a time of this device to get the server's */
  clock: number
  of: Record<string, ServerChange | undefined>
}

type AllChanges = (kind: string) => Changes

/** To be asked for after the records themselves: an absent one is then deleted, or unknown to the server */
export async function getChanges(): Promise<AllChanges> {
  const answer = await api.getChanges().catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return undefined
    throw e
  })
  if (!answer?.changes) return () => ({ known: false, clock: 0, of: {} })
  const clock = timeOf(answer.now) - Date.now()
  return (kind) => ({ known: true, clock, of: answer.changes[kind] ?? {} })
}

/** Which of two writes of a record came of the other, by the times of the writes before each */
function isAfter(written: number, past: number[] | undefined, trimmed: boolean | undefined, other: number): boolean {
  if (!past) return written >= other
  return written === other || past.includes(other) || (!!trimmed && other < (past[0] ?? 0))
}

const hasText = (whole: unknown, part: unknown) =>
  typeof whole === 'string' && typeof part === 'string' && part !== '' && whole.includes(part)

/**
 * What both sides had, and what the other side has now. What the server has lost, or has as it was before that, it
 * had as this device has seen it. With a value written over another past there is nothing in common.
 */
export function sides<T>(
  row: Synced<T>,
  there: { value?: T } | undefined,
  change: ServerChange | undefined,
  known: boolean,
): { base?: T; theirs?: T } {
  const { base, sent, seen, past } = row
  const theirs = there?.value
  if (known) {
    const lost = { base, theirs: base }
    if (!change) {
      if (!there || seen) return lost
    } else {
      if (!there && !change.deleted) return lost
      const written = timeOf(change.updated)
      if (seen && !isAfter(written, change.history?.map(timeOf), change.trimmed, seen)) {
        return isAfter(seen, past, hasMore(past), written) ? lost : { theirs }
      }
    }
  }
  // The answer to the last try did not come, the record did, and may have been added to since
  if (sent && (same(theirs, sent.value) || hasText(theirs, sent.value))) return { base: sent.from, theirs }
  return { base, theirs }
}

/** So many earlier times, as many as the server keeps: there may have been more */
const MANY = 20
const hasMore = (past: number[] | undefined) => past?.length === MANY

/** How the record stands now, by what the server has said of it and by the time of what it was sent after that */
function agreedAt(change: ServerChange | undefined, sentAt?: string | null | false): Pick<Synced, 'seen' | 'past'> {
  const seen = timeOf(sentAt || change?.updated) || undefined
  const times = [...(change?.history ?? []), ...(change && sentAt ? [change.updated] : [])].map(timeOf)
  return { seen, past: seen ? times.slice(-MANY) : undefined }
}

// ── A status, a note, tags, a rating, progress ───────────────────────────────

type ServerRecords<T> = Record<string, { value?: T; updated?: string }>

interface BookRecordApi<T> {
  /** With the time of the last change where one value has to win */
  pull: () => Promise<ServerRecords<T>>
  push: (bookId: string, value: T | undefined) => Promise<{ updated?: string }>
  merge: (versions: Versions<T>, mineIsNewer: boolean) => T | undefined
}

const valuesOf = <From, T>(map: Record<string, From>, read: (row: From) => { value?: T; updated?: string }) =>
  Object.fromEntries(Object.entries(map).map(([bookId, row]) => [bookId, read(row)]))

const bookRecords: { [K in keyof BookRecords]: BookRecordApi<BookRecords[K]> } = {
  statuses: {
    pull: async () =>
      valuesOf(await api.getAllBookStatuses(), ({ status, updated }) => ({ value: status || undefined, updated })),
    push: (bookId, status) => (status ? api.setBookStatus(bookId, status) : api.removeBookStatus(bookId)),
    merge: mergeValue,
  },
  notes: {
    pull: async () => valuesOf(await api.getAllNotesMap(), (value) => ({ value })),
    push: (bookId, note) => (note ? api.setNote(bookId, note) : api.deleteNote(bookId)),
    merge: mergeText,
  },
  tags: {
    pull: async () => valuesOf(await api.getAllTagsMap(), (value) => ({ value })),
    push: (bookId, tags) => api.setTags(bookId, tags ?? []),
    merge: (versions) => {
      const tags = mergeList(versions)
      return tags.length ? tags : undefined
    },
  },
  ratings: {
    pull: async () => valuesOf(await api.getAllRatingsMap(), ({ rating, updated }) => ({ value: rating, updated })),
    push: (bookId, rating) => api.setRating(bookId, rating ?? 0),
    merge: mergeValue,
  },
  progress: {
    pull: async () => valuesOf(await api.getAllProgress(), ({ pct }) => ({ value: pct || undefined })),
    push: (bookId, pct) => api.setProgress(bookId, pct ?? 0),
    merge: mergeProgress,
  },
}

/** `sent` is on its way: it is noted before the request, whose answer may not come */
const noteSending = <K extends keyof BookRecords>(kind: K, bookId: string, sending: Synced<BookRecords[K]>) =>
  inTurn(async () => local.setSyncRow(kind, bookId, { ...(await local.getSyncRow(kind, bookId)), ...sending }))

async function syncBookRecords<K extends keyof BookRecords>(
  kind: K,
  server: ServerRecords<BookRecords[K]>,
  { known, clock, of }: Changes,
) {
  type Value = BookRecords[K]
  const { push, merge } = bookRecords[kind]
  const here = await local.getRecords(kind)
  const rows = await local.getSyncRows<Value>(kind)
  const books = new Set([...Object.keys(server), ...rows.keys(), ...Object.keys(here).filter(isCatalogBook)])

  async function sync(bookId: string) {
    const mine: Value | undefined = here[bookId]
    const row = rows.get(bookId) ?? {}
    const there = server[bookId]
    const change = of[bookId]
    let sentAt: string | undefined
    // No version of the server deletes progress: it is 0 then
    const { base, theirs } = sides(row, there, change, known || kind === 'progress')
    const mineIsNewer = (row.at ?? -Infinity) + clock > timeOf(change?.updated ?? there?.updated)
    const merged = merge({ base, mine, theirs }, mineIsNewer)
    if (!same(merged, there?.value)) {
      await noteSending(kind, bookId, { base, sent: { value: merged, from: mine } })
      sentAt = (await push(bookId, merged))?.updated
    }
    const agreed: Synced<Value> = { base: merged, ...agreedAt(change, sentAt) }
    if (same(merged, mine) && same(agreed, row)) return
    await inTurn(async () => {
      const now = await local.getRecord(kind, bookId)
      const next = same(now, mine) ? merged : merge({ base: mine, mine: now, theirs: merged }, true)
      if (!same(next, now)) await local.setRecord(kind, bookId, next)
      const before = await local.getSyncRow<Value>(kind, bookId)
      // Changed here while the server was answering: that goes with the next sync
      const after = { ...agreed, at: same(next, merged) ? undefined : before?.at }
      if (!same(before, after)) await local.setSyncRow(kind, bookId, after)
    })
  }
  for (const bookId of books) await sync(bookId).catch(() => {}) // the next sync tries again
}

// ── Bookmarks, quotes, collections ─────────────────────────────────────

type ListKind = 'bookmarks' | 'quotes' | 'collections'

interface ListApi<T extends SyncedEntry<C>, Row extends { id: number; uid?: string }, C> {
  kind: ListKind
  stored: () => Promise<T[]>
  save: (entry: T) => Promise<void>
  drop: (entry: T) => Promise<void>
  pull: () => Promise<Row[]>
  /** `kept` — of what it was sent, where the server may keep less */
  create: (entry: T, content: C) => Promise<{ id: number; uid?: string; updated?: string | null; kept?: C }>
  update: (id: number, content: C) => Promise<{ kept?: C; updated?: string | null }>
  remove: (id: number) => Promise<unknown>
  /** Of a book kept on this device only, it is not for the server */
  isForServer?: (entry: T) => boolean
  /** The same number on this device */
  isSame: (a: T, b: T) => boolean
  /** An entry the server does not know and a row that are one and the same */
  isTwin: (entry: T, row: Row) => boolean
  contentOf: (entry: T) => C
  withContent: (entry: T, content: C) => T
  /** Where the server is told less than there is here: what it is told, and the way back */
  forServer?: (content: C) => C
  fromServer?: (entry: T, content: C) => T
  contentOfRow: (row: Row) => C
  fromRow: (row: Row) => T
  both: (mine: C, theirs: C, base: C | undefined, mineIsNewer: boolean) => C
}

const joinTexts = (mine: string, theirs: string, base?: string) => mergeText({ base, mine, theirs }) ?? ''

/** The server stores positions rounded; two marks this close are the same mark */
const SAME_SPOT_SECONDS = 0.5

const bookmarkApi: ListApi<BookBookmark, ServerBookmark, string> = {
  kind: 'bookmarks',
  stored: local.storedMarks,
  save: local.saveMark,
  drop: local.dropMark,
  pull: async () => Object.values(await api.getAllBookmarksMap()).flat(),
  create: ({ bookId, track, time, uid }, note) => api.addBookmark(bookId, track, time, note, uid),
  update: (id, note) => api.updateBookmark(id, note),
  remove: (id) => api.removeBookmark(id),
  isForServer: ({ bookId }) => isCatalogBook(bookId),
  isSame: (a, b) => a.id === b.id && a.bookId === b.bookId,
  isTwin: ({ bookId, track, time }, row) =>
    bookId === String(row.book_id) && track === row.track_index && Math.abs(time - row.position) < SAME_SPOT_SECONDS,
  contentOf: ({ note }) => note,
  withContent: (mark, note) => ({ ...mark, note }),
  contentOfRow: ({ note }) => note,
  fromRow: ({ id, book_id, track_index, position, note, created_at }) => ({
    id,
    bookId: String(book_id),
    track: track_index,
    time: position,
    note,
    ts: created_at,
  }),
  both: joinTexts,
}

const quoteApi: ListApi<Quote, ServerQuote, string> = {
  kind: 'quotes',
  stored: local.storedQuotes,
  save: local.saveQuote,
  drop: ({ id }) => local.deleteQuote(id),
  pull: () => api.getQuotes(),
  create: ({ book, author, bookId, uid }, text) =>
    api.addQuote({ text, book, author, book_id: bookId && isCatalogBook(bookId) ? Number(bookId) : null, uid }),
  update: (id, text) => api.updateQuote(id, text),
  remove: (id) => api.deleteQuote(id),
  isSame: (a, b) => a.id === b.id,
  isTwin: (quote, row) => quote.text === row.text && quote.book === row.book,
  contentOf: ({ text }) => text,
  withContent: (quote, text) => ({ ...quote, text }),
  contentOfRow: ({ text }) => text,
  fromRow: ({ id, text, book, author, ts, book_id }) => ({
    id,
    text,
    book,
    author,
    ts,
    bookId: book_id ? String(book_id) : undefined,
  }),
  both: joinTexts,
}

/** An earlier version of the server answers with less than the collection */
const keptBooks = (row: Partial<ServerCollection> | undefined) =>
  row?.books ? { kept: collectionApi.contentOfRow(row as ServerCollection) } : {}

const collectionApi: ListApi<Collection, ServerCollection, CollectionContent> = {
  kind: 'collections',
  stored: local.storedCollections,
  save: local.saveCollection,
  drop: ({ id }) => local.deleteCollection(id),
  pull: () => api.getCollections(),
  async create({ uid }, { name, books, description }) {
    const row = await api.createCollection(name, books.map(Number), description, uid)
    return { id: row.id, uid: row.uid, updated: row.updated, ...keptBooks(row) }
  },
  async update(id, { name, books, description }) {
    const row = await api.updateCollection(id, name, books.map(Number), description)
    return { updated: row?.updated, ...keptBooks(row) }
  },
  remove: (id) => api.deleteCollection(id),
  isSame: (a, b) => a.id === b.id,
  // Earlier versions kept the server's id as their own
  isTwin: (col, row) => (col.id === row.id && col.created === row.created_at) || col.name.trim() === row.name.trim(),
  contentOf: ({ name, description, books }) => ({ name, description, books: [...books] }),
  withContent: (col, content) => ({ ...col, ...content }),
  forServer: ({ name, description, books }) => ({ name, description, books: books.filter(isCatalogBook) }),
  fromServer(col, content) {
    const books = [...content.books]
    // Books of this device stay where they stood among the others
    col.books.forEach((id, i) => isCatalogBook(id) || books.splice(i, 0, id))
    return { ...col, ...content, books }
  },
  contentOfRow: ({ name, description, books }) => ({ name, description, books: books.map(String) }),
  fromRow: (row) => ({ id: row.id, ...collectionApi.contentOfRow(row), created: row.created_at }),
  both(mine, theirs, base, mineIsNewer) {
    const one = (key: 'name' | 'description') =>
      mergeValue({ base: base?.[key], mine: mine[key], theirs: theirs[key] }, mineIsNewer) ?? ''
    return {
      name: one('name'),
      description: one('description'),
      books: mergeList({ base: base?.books, mine: mine.books, theirs: theirs.books }),
    }
  },
}

/** As if the server had never met it */
const unmet: Synced = { base: undefined, seen: undefined, past: undefined, sent: undefined }

async function syncList<T extends SyncedEntry<C>, Row extends { id: number; uid?: string; updated?: string | null }, C>(
  list: ListApi<T, Row, C>,
  rows: Row[],
  { known, clock, of }: Changes,
) {
  const { kind, forServer = (content: C) => content, fromServer = list.withContent } = list
  const mergeContents = (versions: Versions<C>, mineIsNewer: boolean) =>
    merge(versions, (mine, theirs) => list.both(mine, theirs, versions.base, mineIsNewer))
  const stored = async (entry: T) => (await list.stored()).find((e) => list.isSame(e, entry))
  const contentOf = (entry: T) => (entry.deleted ? undefined : forServer(list.contentOf(entry)))

  /** The server names the entries it had before they had names by their number and time */
  const nameOnServer = ({ serverId }: T) => Object.keys(of).find((uid) => uid.startsWith(`${serverId} `))

  /** The entry is as it was read: from here on the server may have `sent` */
  const noteSending = (entry: T, sending: Partial<SyncedEntry<C>>) =>
    inTurn(async () => {
      const now = await stored(entry)
      if (!now || !!now.deleted !== !!entry.deleted) return false
      await list.save({ ...now, ...sending })
      return true
    })

  /** Gone on both sides, unless it was changed here meanwhile: then it is a new one */
  const settleGone = (entry: T, change?: ServerChange) =>
    inTurn(async () => {
      const now = await stored(entry)
      if (now && !now.deleted && !same(contentOf(now), contentOf(entry))) {
        return list.save({ ...now, ...unmet, serverId: undefined })
      }
      if (entry.uid && known) await local.setSyncRow(kind, entry.uid, { seen: 1, ...agreedAt(change) })
      if (now) await list.drop(now)
    })

  /** Both sides have `content` now, and what was changed here meanwhile is still to be sent */
  async function settle(entry: T, content: C, agreed: Omit<SyncedEntry<C>, 'id'>) {
    const settled = (now: T, next: C) => ({
      ...fromServer(now, next),
      sent: undefined,
      ...agreed,
      at: same(next, content) ? undefined : now.at,
      deleted: undefined,
    })
    if (same(settled(entry, content), entry)) return
    await inTurn(async () => {
      const now = await stored(entry)
      if (!now) return
      if (now.deleted && !entry.deleted) return list.save({ ...now, ...agreed })
      const mine = contentOf(entry)
      const mineNow = contentOf(now)
      const next = same(mineNow, mine) ? content : mergeContents({ base: mine, mine: mineNow, theirs: content }, true)!
      await list.save(settled(now, next))
    })
  }

  async function sync(entry: T, row: Row | undefined) {
    const uid = row?.uid ?? entry.uid ?? nameOnServer(entry)
    const change = uid ? of[uid] : undefined
    let sentAt: string | null | undefined
    const there = row && { value: list.contentOfRow(row) }
    // It is there under the name given here: what was sent has arrived, though the answer has not
    const arrived = row && !entry.serverId && entry.sent ? { base: entry.sent.from } : {}
    const { base, theirs } = sides({ ...entry, ...arrived }, there, change, known)
    const mineIsNewer = (entry.at ?? -Infinity) + clock > timeOf(change?.updated ?? row?.updated)
    const merged = mergeContents({ base, mine: contentOf(entry), theirs }, mineIsNewer)

    if (merged === undefined) {
      if (row) await list.remove(row.id)
      return settleGone(entry, change)
    }
    const sent = { value: merged, from: contentOf(entry) }
    let met: Omit<SyncedEntry<C>, 'id'> = { uid, serverId: row?.id, base: merged }
    if (!row) {
      const named = { ...entry, uid: entry.uid ?? newUid() }
      if (!(await noteSending(entry, { base, sent, uid: named.uid }))) return
      const { id, uid, updated, kept } = await list.create(named, merged)
      met = { uid, serverId: id, base: kept ?? merged }
      sentAt = updated
    } else if (!same(merged, there!.value)) {
      if (!(await noteSending(entry, { base, sent, uid, serverId: row.id }))) return
      const answer = await list.update(row.id, merged)
      sentAt = answer?.updated
      met.base = answer?.kept ?? merged
    }
    await settle(entry, merged, { ...met, ...agreedAt(change, sentAt) })
  }

  const entries = (await list.stored()).filter((entry) => list.isForServer?.(entry) ?? true)
  const left = new Set(rows)
  const take = (match: (row: Row) => boolean) => {
    const row = [...left].find(match)
    if (row) left.delete(row)
    return row
  }
  const pairs = entries.map((entry) => ({
    entry,
    row: take((row) => (row.uid && entry.uid ? row.uid === entry.uid : row.id === entry.serverId)),
  }))
  // Known rows first, so an entry equal to another one is not mistaken for it
  for (const pair of pairs) {
    const gone = pair.entry.uid && of[pair.entry.uid]?.deleted
    if (!pair.row && !pair.entry.deleted && !gone) pair.row = take((row) => list.isTwin(pair.entry, row))
  }
  for (const { entry, row } of pairs) await sync(entry, row).catch(() => {}) // the next sync tries again

  const gone = await local.getSyncRows(kind)
  for (const row of left) {
    const change = row.uid ? of[row.uid] : undefined
    const { seen, past } = (row.uid && gone.get(row.uid)) || {}
    if (known && seen && (!change || isAfter(seen, past, hasMore(past), timeOf(change.updated)))) {
      await list.remove(row.id).catch(() => {}) // it came back with an old copy
      continue
    }
    await inTurn(async () => {
      const added = list.fromRow(row)
      const here = await list.stored()
      if (here.some((e) => list.isSame(e, added))) added.id = nextId(here)
      const met = { uid: row.uid, serverId: row.id, base: list.contentOfRow(row), ...agreedAt(change) }
      await list.save({ ...added, ...met })
    })
  }
}

// ── Sync ─────────────────────────────────────────────────────────

/** Asks the server for one kind of records; what comes back puts them together with the device's */
const bookKind =
  <K extends keyof BookRecords>(kind: K) =>
  async () => {
    const server = await bookRecords[kind].pull()
    return (changes: AllChanges) => syncBookRecords(kind, server, changes(kind))
  }

const listKind =
  <T extends SyncedEntry<C>, Row extends { id: number; uid?: string }, C>(list: ListApi<T, Row, C>) =>
  async () => {
    const rows = await list.pull()
    return (changes: AllChanges) => syncList(list, rows, changes(list.kind))
  }

const syncs = {
  statuses: bookKind('statuses'),
  notes: bookKind('notes'),
  tags: bookKind('tags'),
  ratings: bookKind('ratings'),
  progress: bookKind('progress'),
  bookmarks: listKind(bookmarkApi),
  quotes: listKind(quoteApi),
  collections: listKind(collectionApi),
}
type Kind = keyof typeof syncs
const ALL_KINDS = Object.keys(syncs) as Kind[]

async function syncKinds(kinds: Kind[]) {
  const { isLoggedIn } = useAuth()
  const { isOnline } = useNetwork()
  if (!isLoggedIn.value || !isOnline.value) return
  // No answer: what was changed waits for the next sync
  const pulled = await Promise.all(kinds.map((kind) => syncs[kind]().catch(() => undefined)))
  const changes = await getChanges()
  for (const [i, sync] of pulled.entries()) {
    if (!sync || !isLoggedIn.value || !isOnline.value) continue
    await sync(changes).catch((e) => console.warn(`[sync] ${kinds[i]}:`, e))
    if (kinds[i] === 'statuses') statusesSynced.value = true
  }
}

/** One after another: two at once would send a change twice */
let running: Promise<void> = Promise.resolve()

export function syncRecords(kinds: Kind[] = ALL_KINDS): Promise<void> {
  running = running
    .then(() => syncKinds(kinds))
    .catch(() => {})
    .then(recordsChanged)
  return tracked(running)
}

// ── Changes ──────────────────────────────────────────────────────

function changed(kind: Kind) {
  recordsChanged()
  void syncRecords([kind])
}

/**
 * An empty value deletes the record. `from` — as it was when the listener began to change it: what another device
 * has written since stays.
 */
async function writeBookRecord<K extends keyof BookRecords>(
  kind: K,
  bookId: string,
  value: BookRecords[K],
  from?: BookRecords[K],
) {
  await inTurn(async () => {
    let next: BookRecords[K] | undefined = value
    if (from !== undefined) {
      const theirs = await local.getRecord(kind, bookId)
      next = bookRecords[kind].merge({ base: from || undefined, mine: value || undefined, theirs }, true)
    }
    if (isCatalogBook(bookId)) await local.markChanged(kind, bookId)
    await local.setRecord(kind, bookId, next)
  })
}

async function saveBookRecord<K extends keyof BookRecords>(
  kind: K,
  bookId: string,
  value: BookRecords[K],
  from?: BookRecords[K],
) {
  await writeBookRecord(kind, bookId, value, from)
  recordsChanged()
  if (isCatalogBook(bookId)) void syncRecords([kind])
}

async function renameTagEverywhere(from: string, to: string) {
  for (const [bookId, tags] of Object.entries(await local.getRecords('tags'))) {
    if (!tags.includes(from)) continue
    const next = tags.map((tag) => (tag === from ? to : tag)).filter(Boolean)
    await writeBookRecord('tags', bookId, [...new Set(next)], tags)
  }
  changed('tags')
}

/** `to` empty: the tag is taken off every book */
const renameTag = (from: string, to: string) => tracked(renameTagEverywhere(from, to))

async function removeEntry<T extends SyncedEntry<C>, Row extends { id: number }, C>(
  list: ListApi<T, Row, C>,
  entry: T,
) {
  await inTurn(async () => {
    const now = (await list.stored()).find((e) => list.isSame(e, entry))
    // The server may have what was sent, though it has not answered
    if (now?.serverId || now?.sent) await list.save({ ...now, deleted: true })
    else if (now) await list.drop(now)
  })
  changed(list.kind)
}

/** `was` — the entry as the listener began to change it. Deleted elsewhere since, it is there again. */
async function editEntry<T extends SyncedEntry<C>, Row extends { id: number }, C>(
  list: ListApi<T, Row, C>,
  was: T,
  content: C,
) {
  await inTurn(async () => {
    const now = (await list.stored()).find((e) => list.isSame(e, was))
    const at = Date.now()
    if (!now) return list.save({ ...list.withContent(was, content), ...unmet, serverId: undefined, at })
    const base = list.contentOf(was)
    const theirs = now.deleted ? undefined : list.contentOf(now)
    const next = merge({ base, mine: content, theirs }, (a, b) => list.both(a, b, base, true)) ?? content
    await list.save({ ...list.withContent(now, next), deleted: undefined, at })
  })
  changed(list.kind)
}

/** A number no other entry has */
const nextId = (entries: { id: number }[]) => Math.max(Date.now(), ...entries.map(({ id }) => id + 1))

async function addEntry<T extends SyncedEntry<C>, Row extends { id: number }, C>(
  list: ListApi<T, Row, C>,
  entry: Omit<T, keyof SyncedEntry>,
): Promise<T> {
  const added = await inTurn(async () => {
    const next = { ...entry, id: nextId(await list.stored()), uid: newUid() } as T
    await list.save(next)
    return next
  })
  changed(list.kind)
  return added
}

const addBookmark = (mark: Omit<BookBookmark, keyof SyncedEntry>) => addEntry(bookmarkApi, mark)
const editBookmark = (mark: BookBookmark, note: string) => editEntry(bookmarkApi, mark, note)
const removeBookmark = (mark: BookBookmark) => removeEntry(bookmarkApi, mark)

const addQuote = (quote: Omit<Quote, keyof SyncedEntry>) => addEntry(quoteApi, quote)
const editQuote = (quote: Quote, text: string) => editEntry(quoteApi, quote, text)
const removeQuote = (quote: Quote) => removeEntry(quoteApi, quote)

const addCollection = (name: string, books: string[] = []) =>
  // A copy: IndexedDB refuses the reactive lists of the screens
  addEntry(collectionApi, { name, books: [...books], description: '', created: new Date().toISOString() })

function editCollection(col: Collection, patch: Partial<CollectionContent>) {
  const content = { ...collectionApi.contentOf(col), ...patch }
  return editEntry(collectionApi, col, { ...content, books: [...content.books] })
}

const removeCollection = (col: Collection) => removeEntry(collectionApi, col)

/**
 * The book is deleted: its place, bookmarks, note, tags, rating and status go, collections are left without it.
 * A quote is the listener's own text: it stays under the book's name, only the link is gone.
 */
async function forgetBook(bookId: string) {
  await inTurn(async () => {
    await local.forgetBook(bookId)
    for (const quote of await local.storedQuotes()) {
      if (quote.bookId === bookId) await local.saveQuote({ ...quote, bookId: undefined })
    }
  })
  for (const col of await local.getCollections()) {
    if (col.books.includes(bookId)) await editCollection(col, { books: col.books.filter((id) => id !== bookId) })
  }
  recordsChanged()
}

export function useRecords() {
  return {
    version,
    statusesSynced,
    getBookRecord: local.getRecord,
    getBookRecords: local.getRecords,
    saveBookRecord,
    renameTag,
    addBookmark,
    editBookmark,
    removeBookmark,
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
