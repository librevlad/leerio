/** The server's side of the records, as server/db.py keeps them: names of entries, times of changes, answers */
import { vi } from 'vitest'
import type { ServerBookmark, ServerChange, ServerCollection, ServerQuote } from '../types'

interface Records {
  statuses: Record<string, { status: string; updated: string }>
  notes: Record<string, string>
  tags: Record<string, string[]>
  ratings: Record<string, { rating: number; updated: string }>
  progress: Record<string, { pct: number }>
  quotes: ServerQuote[]
  collections: ServerCollection[]
  bookmarks: ServerBookmark[]
  changes: Record<string, Record<string, ServerChange>>
  lastId: number
  /** Books it does not have: null for any */
  books: number[] | null
}

const empty = (): Records => ({
  statuses: {},
  notes: {},
  tags: {},
  ratings: {},
  progress: {},
  quotes: [],
  collections: [],
  bookmarks: [],
  changes: {},
  lastId: 0,
  books: null,
})

type Entry = { id: number; uid?: string }
type Kind = keyof Omit<Records, 'lastId' | 'changes' | 'books'>

export function fakeServer() {
  const data = empty()
  /** An earlier version: no names, no times of changes */
  const version = { old: false }

  let last = 0
  /** Each write a little later than the one before, as it is on a real one; written as SQLite does */
  function now(minutes = 0) {
    last = Math.max(last + 1, Date.now())
    return new Date(last + minutes * 60_000).toISOString().replace('T', ' ').replace('Z', '')
  }
  function changed(kind: Kind, key: string, deleted = false, minutes = 0) {
    const before = data.changes[kind]?.[key]
    const written = now(minutes)
    const updated = before && before.updated > written ? before.updated : written
    const history = before ? [...(before.history ?? []), before.updated].slice(-20) : []
    ;(data.changes[kind] ??= {})[key] = {
      updated,
      deleted,
      ...(kind !== 'progress' && { history, trimmed: history.length === 20 }),
    }
    return updated
  }
  const answer = (updated: string) => (version.old ? { ok: true } : { ok: true, updated })

  /** Written on another device of the same person; `minutes` from now */
  function put(kind: 'statuses' | 'notes' | 'tags' | 'ratings' | 'progress', id: string, value: unknown, minutes = 0) {
    const updated = changed(kind, id, !value || (Array.isArray(value) && !value.length), minutes)
    const rows = data[kind] as Record<string, unknown>
    if (data.changes[kind]![id]!.deleted) delete rows[id]
    else if (kind === 'statuses') rows[id] = { status: value, updated }
    else if (kind === 'ratings') rows[id] = { rating: value, updated }
    else rows[id] = kind === 'progress' ? { pct: value } : value
    return answer(updated)
  }

  type List = 'quotes' | 'collections' | 'bookmarks'
  function find(list: List, id: number): Entry {
    const row = (data[list] as Entry[]).find((r) => r.id === id)
    if (!row) throw new Error('404')
    return row
  }
  function add<T extends object>(list: List, uid: string | undefined, content: T): T & Entry {
    const rows = data[list] as Entry[]
    const known = uid && !version.old && rows.find((r) => r.uid === uid)
    if (known) return structuredClone(known) as T & Entry
    const id = ++data.lastId
    const row: Entry = version.old ? { id, ...content } : { id, uid: uid ?? `${id} made`, ...content }
    rows.push(row)
    const updated = row.uid && changed(list, row.uid)
    return structuredClone(version.old ? row : { ...row, updated }) as T & Entry
  }
  function change(list: List, id: number, content: object, minutes = 0) {
    const row = find(list, id)
    Object.assign(row, content)
    return answer(changed(list, row.uid ?? '', false, minutes))
  }
  function remove(list: List, id: number) {
    const row = find(list, id)
    const rows = data[list] as Entry[]
    rows.splice(rows.indexOf(row), 1)
    return answer(changed(list, row.uid ?? '', true))
  }
  const known = (books: number[]) => books.filter((id) => !data.books || data.books.includes(id))

  const api = {
    getChanges: vi.fn(async () => {
      if (version.old) throw new (await import('../utils/apiError')).ApiError(404, 'Not Found')
      return { now: now(), changes: structuredClone(data.changes) }
    }),
    getAllBookStatuses: vi.fn(async () => structuredClone(data.statuses)),
    setBookStatus: vi.fn(async (id: string, status: string) => put('statuses', id, status)),
    removeBookStatus: vi.fn(async (id: string) => put('statuses', id, '')),
    getAllNotesMap: vi.fn(async () => ({ ...data.notes })),
    setNote: vi.fn(async (id: string, text: string) => put('notes', id, text)),
    deleteNote: vi.fn(async (id: string) => put('notes', id, '')),
    getAllTagsMap: vi.fn(async () => structuredClone(data.tags)),
    setTags: vi.fn(async (id: string, tags: string[]) => put('tags', id, tags)),
    getAllRatingsMap: vi.fn(async () => structuredClone(data.ratings)),
    setRating: vi.fn(async (id: string, rating: number) => put('ratings', id, rating)),
    getAllProgress: vi.fn(async () => structuredClone(data.progress)),
    setProgress: vi.fn(async (id: string, pct: number) => {
      data.progress[id] = { pct }
      return answer(changed('progress', id))
    }),
    getQuotes: vi.fn(async () => structuredClone(data.quotes)),
    addQuote: vi.fn(async ({ uid, ...quote }: Omit<ServerQuote, 'id' | 'ts'>) =>
      add('quotes', uid, { ...quote, ts: '2026-12-24' }),
    ),
    updateQuote: vi.fn(async (id: number, text: string) => change('quotes', id, { text })),
    deleteQuote: vi.fn(async (id: number) => remove('quotes', id)),
    getCollections: vi.fn(async () => structuredClone(data.collections)),
    createCollection: vi.fn(async (name: string, books: number[], description: string, uid?: string) => {
      const row = add('collections', uid, {
        name,
        books: known(books),
        description,
        created_at: '2026-12-24',
        updated: now(),
      })
      return version.old ? { ok: true, id: row.id } : row
    }),
    updateCollection: vi.fn(async (id: number, name: string, books: number[], description: string) => {
      const row = find('collections', id) as ServerCollection
      const next = { name, books: known(books), description }
      if (JSON.stringify(next) !== JSON.stringify({ name: row.name, books: row.books, description: row.description })) {
        change('collections', id, next)
      }
      return version.old
        ? { ok: true }
        : { ...structuredClone(row), updated: data.changes.collections![row.uid!]!.updated }
    }),
    deleteCollection: vi.fn(async (id: number) => remove('collections', id)),
    getAllBookmarksMap: vi.fn(async () => {
      const map: Record<string, ServerBookmark[]> = {}
      for (const row of data.bookmarks) (map[row.book_id] ??= []).push({ ...row })
      return map
    }),
    addBookmark: vi.fn(async (bookId: string, track: number, time: number, note: string, uid?: string) =>
      add('bookmarks', uid, {
        book_id: +bookId,
        track_index: track,
        position: time,
        note,
        created_at: '2026-12-24',
      }),
    ),
    updateBookmark: vi.fn(async (id: number, note: string) => change('bookmarks', id, { note })),
    removeBookmark: vi.fn(async (id: number) => remove('bookmarks', id)),
  }

  return {
    data,
    api,
    version,
    put,
    add,
    change,
    remove,
    reset: () => void Object.assign(data, empty(), { lastId: data.lastId }),
    /** A copy of the database to put back later */
    copy: () => structuredClone(data),
    putBack: (copy: Records) => void Object.assign(data, structuredClone(copy)),
  }
}
