/** The server's side of the records, as server/records.py keeps them: versions, and writes over a known one only */
import type { RecordWrite, ServerRecord, ServerRecords, WriteAnswer } from '../types'

type Kind = 'statuses' | 'notes' | 'tags' | 'ratings' | 'progress'
type List = 'quotes' | 'collections' | 'bookmarks'
type Records = Record<Kind | List, Record<string, ServerRecord>>

interface QuoteRow {
  text: string
  book: string
  author: string
  book_id: number | string | null
  ts: string
}
interface CollectionRow {
  name: string
  description: string
  books: (number | string)[]
  ts: string
}
interface BookmarkRow {
  book_id: number | string
  track: number
  /** Not there at all: of a server that does not know the names */
  filename?: string | null
  time: number
  note: string
  ts: string
}
type Row<L extends List> = L extends 'quotes' ? QuoteRow : L extends 'collections' ? CollectionRow : BookmarkRow
type Entry<L extends List> = Row<L> & { uid: string }

const ROW: { [L in List]: Row<L> } = {
  quotes: { text: '', book: '', author: '', book_id: null, ts: '2026-12-24' },
  collections: { name: '', description: '', books: [], ts: '2026-12-24' },
  bookmarks: { book_id: 7, track: 0, time: 0, note: '', ts: '2026-12-24' },
}

const empty = (name = `server ${Math.random()}`) => ({
  name,
  records: {
    statuses: {},
    notes: {},
    tags: {},
    ratings: {},
    progress: {},
    quotes: {},
    collections: {},
    bookmarks: {},
  } as Records,
  places: {} as Record<string, string>,
})

const known = (value: unknown) => (Array.isArray(value) && !value.length ? undefined : value || undefined)

/** `name` — of the database: the accounts of one server share it */
export function recordsServer(name?: string) {
  let state = empty(name)
  const settings = {
    /** Books it does not have: null for any */
    books: null as number[] | null,
    /** Whether it keeps the names of the chapters of bookmarks */
    names: false,
  }

  const has = (book: number | string) =>
    String(book).startsWith('fs:') || !settings.books || settings.books.includes(Number(book))

  let last = 0
  let made = 0
  /** Each write a little later than the one before, as it is on a real one; written as SQLite does */
  function now(minutes = 0) {
    last = Math.max(last + 1, Date.now())
    return new Date(last + minutes * 60_000).toISOString().replace('T', ' ').replace('Z', '')
  }
  function write(kind: Kind | List, key: string, value: unknown, mark = `other${made++}`, minutes = 0) {
    const before = state.records[kind][key]
    const written = now(minutes)
    const updated = before?.updated && before.updated > written ? before.updated : written
    const history = before?.rev ? [...(before.history ?? []), before.rev].slice(-20) : []
    const record: ServerRecord = {
      ...(value !== undefined && { value: structuredClone(value) }),
      rev: `${updated}~${mark}`,
      updated,
      deleted: value === undefined,
      ...(kind !== 'progress' && { history, trimmed: history.length === 20 }),
    }
    state.records[kind][key] = record
    return record
  }

  function take({ kind, key, expected, value, mark }: RecordWrite): WriteAnswer {
    const list = kind as Kind | List
    if ((state.records[list][key]?.rev ?? null) !== expected) return { conflict: true }
    const about = kind === 'bookmarks' ? (value as BookmarkRow | null)?.book_id : kind in ROW ? undefined : key
    if (value !== null && about !== undefined && !has(about)) return { refused: true }
    let kept = value ?? undefined
    if (kind === 'collections' && kept) {
      const { books, ...rest } = kept as CollectionRow
      kept = { ...rest, books: books.filter(has) }
    }
    const before = state.records[list][key]
    if (kind === 'bookmarks' && kept) {
      const { filename, ...mark } = kept as BookmarkRow
      const was = before?.value as BookmarkRow | undefined
      const name = filename || (was?.track === mark.track ? was.filename : undefined) || null
      kept = settings.names ? { ...mark, filename: name } : mark
    }
    const isSame = expected && JSON.stringify(before?.value) === JSON.stringify(kept)
    const { rev } = isSame ? before! : write(list, key, kept, mark)
    return { rev, value: structuredClone(kept ?? null) }
  }

  const values = <T>(kind: Kind) =>
    Object.fromEntries(
      Object.entries(state.records[kind]).flatMap(([key, { value }]) => (value === undefined ? [] : [[key, value]])),
    ) as Record<string, T>
  const rows = <L extends List>(list: L): Entry<L>[] =>
    Object.entries(state.records[list]).flatMap(([uid, { value }]) =>
      value === undefined ? [] : [{ ...(value as Row<L>), uid }],
    )

  const api = {
    async getRecords(kinds: string[]): Promise<ServerRecords> {
      const records = Object.fromEntries(Object.entries(state.records).filter(([kind]) => kinds.includes(kind)))
      if (settings.names && records.bookmarks) {
        for (const { value } of Object.values(records.bookmarks)) if (value) (value as BookmarkRow).filename ??= null
      }
      return structuredClone({ server: state.name, now: now(), records, places: state.places })
    },
    async writeRecords({ server, writes }: { server: string; writes: RecordWrite[] }) {
      if (server !== state.name) throw new Error('409')
      return writes.map(take)
    },
  }

  return {
    api,
    settings,
    /** What it has, without versions */
    get data() {
      return {
        statuses: values<string>('statuses'),
        notes: values<string>('notes'),
        tags: values<string[]>('tags'),
        ratings: values<number>('ratings'),
        progress: values<number>('progress'),
        quotes: rows('quotes'),
        collections: rows('collections'),
        bookmarks: rows('bookmarks'),
      }
    },
    /** Written on another device of the same person, over what is there; `minutes` from now */
    put: (kind: Kind, id: string, value: unknown, minutes = 0) =>
      void write(kind, id, known(value), undefined, minutes),
    add<L extends List>(list: L, content: Partial<Row<L>>, uid = `added${made++}`) {
      write(list, uid, { ...ROW[list], ...content })
      return uid
    },
    change<L extends List>(list: L, { uid }: { uid: string }, patch: Partial<Row<L>>, minutes = 0) {
      write(list, uid, { ...(state.records[list][uid]!.value as object), ...patch }, undefined, minutes)
    },
    remove: (list: List, { uid }: { uid: string }) => void write(list, uid, undefined),
    /** Kept since before it had versions */
    keep(kind: Kind | List, key: string, value: unknown) {
      state.records[kind][key] = { value, updated: '2026-01-01 00:00:00' }
    },
    /** Another one in its place, with nothing in it */
    reset: () => void (state = empty()),
    /** A copy of the database to put back later */
    copy: () => structuredClone(state),
    putBack: (copy: ReturnType<typeof empty>) => void (state = structuredClone(copy)),
  }
}
