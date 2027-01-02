/**
 * What a listener keeps about books: a status, a note, tags, a rating and progress of each book; bookmarks,
 * quotes and collections.
 *
 * The device's copy is the one the screens read. `syncRecords` reads the server's as it is at one moment, puts the
 * two together and sends what has to change there. What both had last time is kept beside each record, so a change
 * made on either side is known (utils/merge). The server names every version of a record:
 * - a write says which version it takes the place of, and is not taken when another device was first: then all of it
 *   is done again with what is there by now;
 * - a record the server does not have, or has as it was before, is a deletion or a change only if the versions say
 *   so: it may be another server, or an old copy of its database.
 *
 * The server keeps records of catalog books and of folders with sound on the device: those come back once the app is
 * installed again. Records of a book added from files stay on the device with its sound.
 */
import { ref } from 'vue'
import { api } from '../api'
import type {
  BookRecords,
  Collection,
  CollectionContent,
  Quote,
  RecordWrite,
  ServerRecord,
  ServerRecords,
  Synced,
  SyncedEntry,
  Version,
  WriteAnswer,
} from '../types'
import { exclusive } from '../utils/exclusive'
import { merge, mergeList, mergeProgress, mergeText, mergeValue, same, type Versions } from '../utils/merge'
import { isSameChapterOf } from '../utils/places'
import { timeOf } from '../utils/serverTime'
import { tracked } from '../utils/sessionAccount'
import { useAuth } from './useAuth'
import {
  hasServerRecords,
  isCatalogBook,
  isFolderBook,
  isMadeHere,
  nameOf,
  useLocalData,
  type BookBookmark,
} from './useLocalData'
import { useNetwork } from './useNetwork'
import { useOfflineQueue } from './useOfflineQueue'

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

const newMark = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

// ── Versions ─────────────────────────────────────────────────────

const versionTime = (version: Version) => (typeof version === 'number' ? version : timeOf(version.split('~')[0]))

const isSameVersion = (a: Version, b: Version) => (typeof a === typeof b ? a === b : versionTime(a) === versionTime(b))

/** Which of two versions came of the other, by the ones before each */
function isAfter(version: Version, past: Version[] | undefined, trimmed: boolean | undefined, other: Version): boolean {
  if (!past) return versionTime(version) >= versionTime(other)
  return (
    [version, ...past].some((v) => isSameVersion(v, other)) ||
    (!!trimmed && versionTime(other) < versionTime(past[0] ?? 0))
  )
}

/** So many earlier versions, as many as the server keeps: there may have been more */
const MANY = 20
const hasMore = (past: Version[] | undefined) => past?.length === MANY

/**
 * What both sides had, and what the other side has now. What the server has lost, or has as it was before that, it
 * had as this device has seen it. With a value written over another past there is nothing in common.
 */
export function sides<T>(row: Synced<T>, there: ServerRecord<T> | undefined): { base?: T; theirs?: T } {
  const { base, sent, seen, past } = row
  const lost = { base, theirs: base }
  if (!there) return lost
  const { value: theirs, rev, history, trimmed, deleted } = there
  if (!rev) return seen ? lost : { base, theirs }
  // The answer did not come, what was sent did, and may have been added to since
  if (sent && [rev, ...(history ?? [])].some((v) => v.endsWith(`~${sent.mark}`))) return { base: sent.from, theirs }
  if (theirs === undefined && !deleted) return lost
  if (seen && !isAfter(rev, history, trimmed, seen)) return isAfter(seen, past, hasMore(past), rev) ? lost : { theirs }
  return { base, theirs }
}

/** How the record stands once both sides have the same: `written` over `there`, or `there` itself */
function agreedAt(there: ServerRecord | undefined, written?: string): Pick<Synced, 'seen' | 'past'> {
  const { rev, history = [] } = there ?? {}
  if (!written) return { seen: rev, past: rev ? there?.history : undefined }
  return { seen: written, past: [...history, ...(rev ? [rev] : [])].slice(-MANY) }
}

/** What one sync has to do about one record */
interface Step {
  /** What the server has to be sent, if anything */
  write?: Omit<RecordWrite, 'mark'>
  /** Notes that it is on its way under `mark`; false: the record has been changed here meanwhile */
  sending?: (mark: string) => Promise<boolean>
  /** Both sides have it now */
  settle: (answer?: WriteAnswer) => Promise<void>
}

// ── A status, a note, tags, a rating, progress ───────────────────────────────

type Merge<T> = (versions: Versions<T>, mineIsNewer: boolean) => T | undefined

const mergeTags: Merge<string[]> = (versions) => {
  const tags = mergeList(versions)
  return tags.length ? tags : undefined
}

const mergeRecord: { [K in keyof BookRecords]: Merge<BookRecords[K]> } = {
  statuses: mergeValue,
  notes: mergeText,
  tags: mergeTags,
  ratings: mergeValue,
  progress: mergeProgress,
}

async function planBookRecords<K extends keyof BookRecords>(
  kind: K,
  server: Record<string, ServerRecord<BookRecords[K]>>,
  clock: number,
): Promise<Step[]> {
  type Value = BookRecords[K]
  const merge = mergeRecord[kind]
  const here = await local.getRecords(kind)
  const rows = await local.getSyncRows<Value>(kind)

  function plan(bookId: string): Step {
    const mine: Value | undefined = here[bookId]
    const row = rows.get(bookId) ?? {}
    const there = server[bookId]
    const { base, theirs } = sides(row, there)
    const mineIsNewer = (row.at ?? -Infinity) + clock > timeOf(there?.updated)
    const merged = merge({ base, mine, theirs }, mineIsNewer)

    async function settle(answer?: WriteAnswer) {
      // The server may keep less than it was sent
      const both = answer ? ((answer.value ?? undefined) as Value | undefined) : merged
      const agreed: Synced<Value> = { base: both, ...agreedAt(there, answer?.rev) }
      if (same(both, mine) && same(agreed, row)) return
      await inTurn(async () => {
        const now = await local.getRecord(kind, bookId)
        const next = same(now, mine) ? both : merge({ base: mine, mine: now, theirs: both }, true)
        if (!same(next, now)) await local.setRecord(kind, bookId, next)
        const before = await local.getSyncRow<Value>(kind, bookId)
        // Changed here while the server was answering: that goes with the next sync
        const after = { ...agreed, at: same(next, both) ? undefined : before?.at }
        if (!same(before, after)) await local.setSyncRow(kind, bookId, after)
      })
    }
    if (same(merged, there?.value)) return { settle }
    return {
      write: { kind, key: bookId, expected: there?.rev ?? null, value: merged ?? null },
      async sending(mark) {
        const before = await local.getSyncRow<Value>(kind, bookId)
        await local.setSyncRow(kind, bookId, { ...before, base, sent: { mark, value: merged, from: mine } })
        return true
      },
      settle,
    }
  }
  const books = new Set([...Object.keys(server), ...rows.keys(), ...Object.keys(here)])
  return [...books].filter(hasServerRecords).map(plan)
}

// ── Bookmarks, quotes, collections ─────────────────────────────────────

type ListKind = 'bookmarks' | 'quotes' | 'collections'

interface ListApi<T extends SyncedEntry<C>, Row, C> {
  kind: ListKind
  stored: () => Promise<T[]>
  save: (entry: T) => Promise<void>
  drop: (entry: T) => Promise<void>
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
  toRow: (entry: T, content: C) => Row
  contentOfRow: (row: Row) => C
  fromRow: (row: Row) => Omit<T, 'id'>
  /** What they are tied to is not their content: the entry tied as both sides agree, and whether the row is behind */
  tied?: (entry: T, row: Row) => T
  isTiedAs?: (entry: T, row: Row) => boolean
  both: (mine: C, theirs: C, base: C | undefined, mineIsNewer: boolean) => C
}

const joinTexts = (mine: string, theirs: string, base?: string) => mergeText({ base, mine, theirs }) ?? ''

/** The server stores positions rounded; two marks this close are the same mark */
const SAME_SPOT_SECONDS = 0.5

/** A number of the catalog or a folder, as the server has it */
type BookId = number | string
const toBookId = (id: string): BookId => (isCatalogBook(id) ? Number(id) : id)

interface BookmarkRow {
  book_id: BookId
  track: number
  /** null: nobody has said it yet; absent: the server is of an earlier version and does not keep it */
  filename?: string | null
  time: number
  note: string
  ts: string
}

const bookmarkApi: ListApi<BookBookmark, BookmarkRow, string> = {
  kind: 'bookmarks',
  stored: local.storedMarks,
  save: local.saveMark,
  drop: local.dropMark,
  isForServer: ({ bookId }) => hasServerRecords(bookId),
  isSame: (a, b) => a.id === b.id && a.bookId === b.bookId,
  isTwin: (mark, row) =>
    mark.bookId === String(row.book_id) &&
    isSameChapterOf(mark, row) &&
    Math.abs(mark.time - row.time) < SAME_SPOT_SECONDS,
  contentOf: ({ note }) => note,
  withContent: (mark, note) => ({ ...mark, note }),
  toRow: ({ bookId, track, filename, time, ts }, note) => ({
    book_id: toBookId(bookId),
    track,
    ...(filename && { filename }),
    time,
    note,
    ts,
  }),
  contentOfRow: ({ note }) => note,
  fromRow: ({ book_id, filename = null, ...mark }) => ({ ...mark, filename, bookId: String(book_id) }),
  // Only a name may be added to a chapter: a bookmark in another one is another bookmark. One that the device which
  // made it has not told yet is right: another one went by the number. Told once, or two such devices go on for ever
  tied(mark, { track, filename }) {
    const isGuess = !!mark.filename && filename !== mark.filename && !mark.told && isMadeHere(mark)
    return filename && !isGuess ? { ...mark, track, filename, told: true } : mark
  },
  isTiedAs: (mark, { filename }) => !mark.filename || filename === undefined || filename === mark.filename,
  both: joinTexts,
}

interface QuoteRow {
  text: string
  book: string
  author: string
  book_id: BookId | null
  ts: string
}

const linkOf = ({ book_id }: Pick<QuoteRow, 'book_id'>) => (book_id ? String(book_id) : undefined)

const quoteApi: ListApi<Quote, QuoteRow, string> = {
  kind: 'quotes',
  stored: local.storedQuotes,
  save: local.saveQuote,
  drop: ({ id }) => local.deleteQuote(id),
  isSame: (a, b) => a.id === b.id,
  isTwin: (quote, row) => quote.text === row.text && quote.book === row.book,
  contentOf: ({ text }) => text,
  withContent: (quote, text) => ({ ...quote, text }),
  toRow: ({ book, author, bookId, ts }, text) => ({
    text,
    book,
    author,
    book_id: bookId && hasServerRecords(bookId) ? toBookId(bookId) : null,
    ts,
  }),
  contentOfRow: ({ text }) => text,
  fromRow: ({ book_id, ...quote }) => ({ ...quote, bookId: linkOf({ book_id }), link: linkOf({ book_id }) }),
  tied(quote, row) {
    const theirs = linkOf(row)
    // Until the book is deleted on one of the sides, it is the same on both
    const isTheirs = quote.bookId === theirs || quote.bookId === quote.link
    return isTheirs ? { ...quote, bookId: theirs, link: theirs } : quote
  },
  // The server refuses a book of the catalog it does not have
  isTiedAs: ({ bookId }, row) => bookId === linkOf(row) || !!(bookId && !isFolderBook(bookId)),
  both: joinTexts,
}

interface CollectionRow {
  name: string
  description: string
  books: BookId[]
  ts: string
}

const collectionApi: ListApi<Collection, CollectionRow, CollectionContent> = {
  kind: 'collections',
  stored: local.storedCollections,
  save: local.saveCollection,
  drop: ({ id }) => local.deleteCollection(id),
  isSame: (a, b) => a.id === b.id,
  isTwin: (col, row) => col.name.trim() === row.name.trim(),
  contentOf: ({ name, description, books }) => ({ name, description, books: [...books] }),
  withContent: (col, content) => ({ ...col, ...content }),
  forServer: ({ name, description, books }) => ({ name, description, books: books.filter(hasServerRecords) }),
  fromServer(col, content) {
    const books = [...content.books]
    // Books added from files stay where they stood among the others
    col.books.forEach((id, i) => hasServerRecords(id) || books.splice(i, 0, id))
    return { ...col, ...content, books }
  },
  toRow: ({ created }, { name, description, books }) => ({
    name,
    description,
    books: books.map(toBookId),
    ts: created,
  }),
  contentOfRow: ({ name, description, books }) => ({ name, description, books: books.map(String) }),
  fromRow: (row) => ({ ...collectionApi.contentOfRow(row), created: row.ts }),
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

async function planList<T extends SyncedEntry<C>, Row, C>(
  list: ListApi<T, Row, C>,
  server: Record<string, ServerRecord<Row>>,
  clock: number,
): Promise<Step[]> {
  const { kind, forServer = (content: C) => content, fromServer = list.withContent } = list
  const mergeContents = (versions: Versions<C>, mineIsNewer: boolean) =>
    merge(versions, (mine, theirs) => list.both(mine, theirs, versions.base, mineIsNewer))
  const contentOf = (entry: T) => (entry.deleted ? undefined : forServer(list.contentOf(entry)))
  const stored = async (entry: T) => (await list.stored()).find((e) => list.isSame(e, entry))

  function plan(entry: T, uid: string, row: ServerRecord<Row> | undefined): Step {
    const there = row && { ...row, value: row.value && list.contentOfRow(row.value) }
    const { base: known, theirs } = sides<C>(entry, there)
    // Deleted in an earlier version, which did not write down what it was
    const base = entry.deleted && !entry.sent && entry.base === undefined ? theirs : known
    const mine = contentOf(entry)
    const mineIsNewer = (entry.at ?? -Infinity) + clock > timeOf(row?.updated)
    const merged = mergeContents({ base, mine, theirs }, mineIsNewer)
    // What an old copy of the database says of it is no news
    const isOld = !!(entry.seen && row?.rev) && !isAfter(row.rev, row.history, row.trimmed, entry.seen)
    const tied = row?.value && !isOld ? (list.tied?.(entry, row.value) ?? entry) : entry

    /** Gone on both sides, unless it was changed here meanwhile: then it is a new one */
    const settleGone = (answer?: WriteAnswer) =>
      inTurn(async () => {
        const now = await stored(entry)
        if (now && !now.deleted && !same(contentOf(now), mine)) {
          return list.save({ ...now, ...unmet, uid: newMark() })
        }
        // Another server knows nothing of it, an old copy of this one may bring it back
        await local.setSyncRow(kind, uid, row ? agreedAt(row, answer?.rev) : { seen: entry.seen, past: entry.past })
        if (now) await list.drop(now)
      })

    /** Both sides have `content` now, and what was changed here meanwhile is still to be sent */
    async function settle(answer?: WriteAnswer) {
      const content = merged!
      // The server may not have a book yet: it is told of it again
      const value = (answer?.value ?? row?.value) as Row | undefined
      const base = answer ? list.contentOfRow(answer.value as Row) : content
      const agreed = { uid, base, sent: undefined, ...agreedAt(row, answer?.rev) }
      const settled = (now: T, next: C) => ({
        ...fromServer(value ? (list.tied?.(now, value) ?? now) : now, next),
        ...agreed,
        at: same(next, content) ? undefined : now.at,
        deleted: undefined,
      })
      if (same(settled(entry, content), entry)) return
      await inTurn(async () => {
        const now = await stored(entry)
        if (!now) return
        if (now.deleted && !entry.deleted) return list.save({ ...now, ...agreed })
        const mineNow = contentOf(now)
        const next = same(mineNow, mine)
          ? content
          : mergeContents({ base: mine, mine: mineNow, theirs: content }, true)!
        await list.save(settled(now, next))
      })
    }

    const isBehind = !!row?.value && list.isTiedAs?.(tied, row.value) === false
    if (same(merged, there?.value) && !isBehind) return { settle: merged === undefined ? settleGone : settle }
    return {
      write: {
        kind,
        key: uid,
        expected: row?.rev ?? null,
        value: merged === undefined ? null : list.toRow(tied, merged),
      },
      async sending(mark) {
        const now = await stored(entry)
        // Another window may have named it already
        if (!now || !!now.deleted !== !!entry.deleted || now.uid !== entry.uid) return false
        await list.save({ ...now, uid, base, sent: { mark, value: merged, from: mine } })
        return true
      },
      settle: merged === undefined ? settleGone : settle,
    }
  }

  const left = new Map(Object.entries(server).map(([uid, row]) => [nameOf(uid), { uid, row }]))
  function take(name: string | undefined) {
    const found = name === undefined ? undefined : left.get(name)
    if (found) left.delete(name!)
    return found
  }
  const entries = (await list.stored()).filter((entry) => list.isForServer?.(entry) ?? true)
  const pairs = entries.map((entry) => ({ entry, met: take(entry.uid && nameOf(entry.uid)) }))
  // Known ones first, so an entry equal to another one is not mistaken for it
  for (const pair of pairs) {
    if (pair.met || pair.entry.deleted) continue
    pair.met = take([...left].find(([, { row }]) => row.value && list.isTwin(pair.entry, row.value))?.[0])
  }
  const steps = pairs.map(({ entry, met }) => plan(entry, met?.uid ?? entry.uid ?? newMark(), met?.row))

  const gone = await local.getSyncRows(kind)
  for (const { uid, row } of left.values()) {
    if (row.value === undefined) continue
    const { value } = row
    const { seen, past } = gone.get(uid) ?? {}
    if (seen !== undefined && (!row.rev || isAfter(seen, past, hasMore(past), row.rev))) {
      // Deleted, it came back with an old copy
      const write = { kind, key: uid, expected: row.rev ?? null, value: null }
      steps.push({ write, settle: async () => {} })
      continue
    }
    steps.push({
      settle: () =>
        inTurn(async () => {
          const here = await list.stored()
          if (here.some((entry) => entry.uid && nameOf(entry.uid) === nameOf(uid))) return
          const added = { ...list.fromRow(value), uid, base: list.contentOfRow(value), ...agreedAt(row) }
          await list.save({ ...added, id: nextId(here) } as T)
        }),
    })
  }
  return steps
}

// ── Sync ─────────────────────────────────────────────────────────

type Kind = keyof BookRecords | ListKind
const LISTS = { bookmarks: bookmarkApi, quotes: quoteApi, collections: collectionApi }
const ALL_KINDS: Kind[] = ['statuses', 'notes', 'tags', 'ratings', 'progress', 'bookmarks', 'quotes', 'collections']

function plan(kind: Kind, { records, now }: ServerRecords): Promise<Step[]> {
  const server = records[kind] ?? {}
  // What to add to a time of this device to get the server's
  const clock = timeOf(now) - Date.now()
  switch (kind) {
    case 'bookmarks':
      return planList(LISTS[kind], server as Record<string, ServerRecord<BookmarkRow>>, clock)
    case 'quotes':
      return planList(LISTS[kind], server as Record<string, ServerRecord<QuoteRow>>, clock)
    case 'collections':
      return planList(LISTS[kind], server as Record<string, ServerRecord<CollectionRow>>, clock)
    default:
      return planBookRecords(kind, server as Record<string, ServerRecord<never>>, clock)
  }
}

/** The server takes no more at once */
const BATCH = 200
/** Other devices were first so many times in a row: the next sync goes on */
const ATTEMPTS = 10

const maySync = () => useAuth().isLoggedIn.value && useNetwork().isOnline.value

/** False: another device was first with some of it */
async function syncOnce(kinds: Kind[]): Promise<boolean> {
  const state = await api.getRecords(kinds)
  const steps = (await Promise.all(kinds.map((kind) => plan(kind, state)))).flat()
  for (const { write, settle } of steps) if (!write) await settle()

  let done = true
  const writes = steps.filter((step) => step.write)
  for (let i = 0; i < writes.length && maySync(); i += BATCH) {
    const batch: { step: Step; write: RecordWrite }[] = []
    await inTurn(async () => {
      for (const step of writes.slice(i, i + BATCH)) {
        const mark = newMark()
        if ((await step.sending?.(mark)) === false) done = false
        else batch.push({ step, write: { ...step.write!, mark } })
      }
    })
    const answers = await api.writeRecords({ server: state.server, writes: batch.map(({ write }) => write) })
    for (const [k, answer] of answers.entries()) {
      if (answer.conflict) done = false
      else if (answer.rev) await batch[k]!.step.settle(answer)
    }
  }
  return done
}

async function syncKinds(kinds: Kind[]) {
  // No answer: what was changed waits for the next sync
  for (let i = 0; i < ATTEMPTS && maySync(); i++) if (await syncOnce(kinds)) break
  if (kinds.includes('statuses') && maySync()) statusesSynced.value = true
}

/** One after another: two at once would send a change twice */
let running: Promise<void> = Promise.resolve()

export function syncRecords(kinds: Kind[] = ALL_KINDS): Promise<void> {
  running = running
    .then(() => syncKinds(kinds))
    .catch((e) => console.warn('[sync] records:', e))
    .then(recordsChanged)
  return tracked(running)
}

// ── Earlier versions ────────────────────────────────────────────────

const FORMER_REQUEST =
  /\/api\/(?:books\/(?<book>\d+|was:[^/]+)\/(?<own>notes|tags|progress)|user\/(?<other>book-status|rating)\/(?<rated>\d+|was:[^/]+)|(?:user\/)?(?<list>quotes|collections|bookmarks)\/(?<id>\d+))$/
const FORMER_KINDS = {
  notes: ['notes', 'text'],
  tags: ['tags', 'tags'],
  progress: ['progress', 'pct'],
  'book-status': ['statuses', 'status'],
  rating: ['ratings', 'rating'],
} as const

/**
 * An earlier version of the app sent its changes one by one, whatever was there by then, and kept the ones it could
 * not send. They become changes made here: the server takes nothing that way any more. What it added is in its place.
 */
export async function takeFormerRequests(): Promise<void> {
  const queue = useOfflineQueue()
  const requests = queue.find(FORMER_REQUEST)
  if (requests.length) {
    const { records } = await api.getRecords(ALL_KINDS)
    for (const { method, url, body } of requests) {
      const { book, own, other, rated, list, id } = FORMER_REQUEST.exec(url)!.groups!
      if (list) {
        if (method === 'POST') continue // it is in its list
        await inTurn(() => takeEntry(list as ListKind, `${id} `, method === 'DELETE', records[list] ?? {}))
        continue
      }
      const [kind, field] = FORMER_KINDS[(own ?? other) as keyof typeof FORMER_KINDS]
      const bookId = decodeURIComponent((book ?? rated)!)
      const here = await local.getRecord(kind, bookId)
      if (method === 'PUT') {
        const { [field]: value } = JSON.parse(body ?? '{}') as Record<string, never>
        await writeBookRecord(kind, bookId, here ?? value!)
      } else if (here === undefined) {
        const { value, rev } = records[kind]?.[bookId] ?? {}
        await inTurn(() => local.setSyncRow(kind, bookId, { base: value, seen: rev }))
      }
    }
    queue.drop(requests)
  }
  queue.drop(queue.find(/\/api\/(quotes|collections|user\/bookmarks\/\d+)$/))
}

/** An entry the server has under that name was deleted here, nothing is left of it but the request; or it was changed */
async function takeEntry(kind: ListKind, name: string, deleted: boolean, server: Record<string, ServerRecord>) {
  const list = LISTS[kind] as unknown as ListApi<SyncedEntry, unknown, unknown>
  const here = await list.stored()
  const entry = here.find(({ uid }) => uid && nameOf(uid) === name)
  if (entry) {
    if (!deleted) await list.save({ ...entry, at: Date.now() })
    return
  }
  const [uid, row] = Object.entries(server).find(([uid]) => nameOf(uid) === name) ?? []
  if (!deleted || !uid || row?.value === undefined) return
  const base = list.contentOfRow(row.value)
  await list.save({ ...list.fromRow(row.value), id: nextId(here), uid, base, seen: row.rev, deleted })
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
      next = mergeRecord[kind]({ base: from || undefined, mine: value || undefined, theirs }, true)
    }
    if (hasServerRecords(bookId)) await local.markChanged(kind, bookId)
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
  if (hasServerRecords(bookId)) void syncRecords([kind])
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

async function removeEntry<T extends SyncedEntry<C>, Row, C>(list: ListApi<T, Row, C>, entry: T) {
  await inTurn(async () => {
    const now = (await list.stored()).find((e) => list.isSame(e, entry))
    // The server may have what was sent, though it has not answered. By its name it knows an entry of an earlier version
    if (now?.seen || now?.sent || (now?.uid && nameOf(now.uid) !== now.uid)) await list.save({ ...now, deleted: true })
    else if (now) await list.drop(now)
  })
  changed(list.kind)
}

/** `was` — the entry as the listener began to change it. Deleted elsewhere since, it is there again. */
async function editEntry<T extends SyncedEntry<C>, Row, C>(list: ListApi<T, Row, C>, was: T, content: C) {
  await inTurn(async () => {
    const now = (await list.stored()).find((e) => list.isSame(e, was))
    const at = Date.now()
    if (!now) return list.save({ ...list.withContent(was, content), ...unmet, uid: newMark(), at })
    const base = list.contentOf(was)
    const theirs = now.deleted ? undefined : list.contentOf(now)
    const next = merge({ base, mine: content, theirs }, (a, b) => list.both(a, b, base, true)) ?? content
    await list.save({ ...list.withContent(now, next), deleted: undefined, at })
  })
  changed(list.kind)
}

/** A number no other entry has */
const nextId = (entries: { id: number }[]) => Math.max(Date.now(), ...entries.map(({ id }) => id + 1))

async function addEntry<T extends SyncedEntry<C>, Row, C>(
  list: ListApi<T, Row, C>,
  entry: Omit<T, keyof SyncedEntry>,
): Promise<T> {
  const added = await inTurn(async () => {
    const next = { ...entry, id: nextId(await list.stored()), uid: newMark() } as T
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
    const marks = isFolderBook(bookId) ? (await local.storedMarks()).filter((m) => m.bookId === bookId) : []
    await local.forgetBook(bookId)
    for (const mark of marks) if (mark.seen || mark.sent) await local.saveMark({ ...mark, deleted: true })
    for (const quote of await local.storedQuotes()) {
      if (quote.bookId === bookId)
        await local.saveQuote({ ...quote, bookId: undefined, link: isFolderBook(bookId) ? bookId : quote.link })
    }
  })
  for (const col of await local.getCollections()) {
    if (col.books.includes(bookId)) await editCollection(col, { books: col.books.filter((id) => id !== bookId) })
  }
  recordsChanged()
  if (isFolderBook(bookId)) void syncRecords()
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
