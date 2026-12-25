import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { ServerBookmark } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

const loggedIn = ref(true)
const online = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }) }))

let rows: ServerBookmark[] = []
let nextId = 1
const offline = () => Promise.reject(new TypeError('Failed to fetch'))
const api = {
  getAllBookmarksMap: vi.fn(async () => {
    const map: Record<string, ServerBookmark[]> = {}
    for (const r of rows) (map[r.book_id] ??= []).push({ ...r })
    return map
  }),
  addBookmark: vi.fn(async (bookId: string, track: number, time: number, note: string) => {
    const row = { id: nextId++, book_id: +bookId, track_index: track, position: time, note, created_at: '2026-12-24' }
    rows.push(row)
    return row
  }),
  updateBookmark: vi.fn(async (id: number, note: string) => {
    rows.find((r) => r.id === id)!.note = note
  }),
  removeBookmark: vi.fn(async (id: number) => {
    rows = rows.filter((r) => r.id !== id)
  }),
}
vi.mock('../api', () => ({
  apiUrl: (path: string) => path,
  api: new Proxy({}, { get: (_, key) => api[key as keyof typeof api] }),
}))

const { useBookmarks, reconcileBookmarks } = await import('./useBookmarks')
const { useLocalData, readMemoryData } = await import('./useLocalData')
const local = useLocalData()

let book = 100
async function open(id = String(++book)) {
  const b = useBookmarks(ref(id))
  await b.load()
  return { id, ...b }
}
const seen = (list: { track: number; time: number; note: string }[]) => list.map((b) => [b.track, b.time, b.note])

beforeEach(() => {
  rows = []
  loggedIn.value = true
  online.value = true
  vi.clearAllMocks()
})

describe('bookmarks of a book', () => {
  it('adds, edits the note and deletes on both sides', async () => {
    const b = await open()
    await b.add(3, 120, '')
    await b.add(1, 5, '')
    expect(seen(b.bookmarks.value)).toEqual([
      [1, 5, ''],
      [3, 120, ''],
    ])
    await b.setNote(b.bookmarks.value[1]!, 'важно')
    expect(rows.map((r) => r.note).sort()).toEqual(['', 'важно'])
    await b.remove(b.bookmarks.value[1]!)
    expect(seen(b.bookmarks.value)).toEqual([[1, 5, '']])
    expect(rows).toHaveLength(1)
    await reconcileBookmarks(local)
    await b.load()
    expect(seen(b.bookmarks.value)).toEqual([[1, 5, '']])
  })

  it('a change made on one screen shows on another', async () => {
    const [player, memory] = [await open('lb:x'), await open('lb:x')]
    await memory.add(1, 5, 'a')
    await vi.waitFor(() => expect(seen(player.bookmarks.value)).toEqual([[1, 5, 'a']]))
    await memory.remove(memory.bookmarks.value[0]!)
    await vi.waitFor(() => expect(player.bookmarks.value).toEqual([]))
  })

  it('a sync shows what it brought', async () => {
    const b = await open()
    await api.addBookmark(b.id, 2, 7, 'from the tablet')
    await reconcileBookmarks(local)
    await vi.waitFor(() => expect(seen(b.bookmarks.value)).toEqual([[2, 7, 'from the tablet']]))
  })

  it('keeps books of the phone away from the server', async () => {
    const b = await open('fs:Book')
    await b.add(0, 10)
    await b.setNote(b.bookmarks.value[0]!, 'x')
    await b.remove(b.bookmarks.value[0]!)
    await reconcileBookmarks(local)
    expect(b.bookmarks.value).toEqual([])
    expect(api.addBookmark).not.toHaveBeenCalled()
  })

  it('brings offline changes to the server on the next sync, once', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    await b.add(0, 20, 'b')
    online.value = false
    await b.add(0, 30, 'c')
    await b.setNote(b.bookmarks.value[0]!, 'a2')
    await b.remove(b.bookmarks.value[1]!)
    expect(seen(b.bookmarks.value)).toEqual([
      [0, 10, 'a2'],
      [0, 30, 'c'],
    ])
    online.value = true
    await reconcileBookmarks(local)
    await reconcileBookmarks(local)
    await b.load()
    const expected = [
      [0, 10, 'a2'],
      [0, 30, 'c'],
    ]
    expect(seen(b.bookmarks.value)).toEqual(expected)
    expect(rows.map((r) => [r.track_index, r.position, r.note])).toEqual(expected)
  })

  it('takes what another device added, edited and deleted', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    await b.add(0, 20, 'b')
    rows[0]!.note = 'from the tablet'
    rows.splice(1, 1)
    rows.push({ id: 900, book_id: +b.id, track_index: 2, position: 7, note: 'new', created_at: '2026-12-24' })
    await reconcileBookmarks(local)
    await b.load()
    expect(seen(b.bookmarks.value)).toEqual([
      [0, 10, 'from the tablet'],
      [2, 7, 'new'],
    ])
  })

  it('a note changed on both devices keeps both texts, with a connection and without one', async () => {
    const b = await open()
    await b.add(0, 10, 'початок')
    rows[0]!.note = 'з планшета'
    await b.setNote(b.bookmarks.value[0]!, 'звідси')
    expect(rows[0]!.note).toBe('з планшета\n\nзвідси')
    expect(seen(b.bookmarks.value)).toEqual([[0, 10, rows[0]!.note]])

    online.value = false
    await b.setNote(b.bookmarks.value[0]!, 'без звязку')
    rows[0]!.note = 'знову з планшета'
    await reconcileBookmarks(local)
    expect(rows[0]!.note).toBe('знову з планшета\n\nбез звязку')
  })

  it('a bookmark deleted on one device and changed on the other stays', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    await b.add(0, 20, 'b')
    online.value = false
    await b.remove(b.bookmarks.value[0]!)
    await b.setNote(b.bookmarks.value[0]!, 'b, змінена тут')
    rows = [{ ...rows[0]!, note: 'a, змінена там' }]
    await reconcileBookmarks(local)
    await b.load()
    const expected = [
      [0, 10, 'a, змінена там'],
      [0, 20, 'b, змінена тут'],
    ]
    expect(seen(b.bookmarks.value)).toEqual(expected)
    expect(rows.map((r) => [r.track_index, r.position, r.note])).toEqual(expected)
  })

  it('marks of an earlier version: a deletion is a deletion, a changed note is sent', async () => {
    const id = String(++book)
    const { createStore, set } = await import('idb-keyval')
    const mark = (n: number, more: object) => ({ id: n, serverId: n, track: 0, time: n, note: 'x', ts: '', ...more })
    const row = (n: number, note: string) => ({
      id: n,
      book_id: +id,
      track_index: 0,
      position: n,
      note,
      created_at: '',
    })
    await set(
      id,
      [mark(901, { deleted: true }), mark(902, { dirty: true, note: 'x, нова' }), mark(903, {})],
      createStore('leerio-bookmarks', 'bookmarks'),
    )
    rows = [row(901, 'x'), row(902, 'x')]
    await reconcileBookmarks(local)
    expect(rows).toEqual([row(902, 'x, нова')])
    expect(await local.getBookmarks(id)).toHaveLength(1)
  })

  it('does not lose a bookmark when the push fails', async () => {
    const b = await open()
    api.addBookmark.mockImplementationOnce(offline)
    await b.add(0, 10, 'a')
    api.addBookmark.mockImplementationOnce(offline)
    await reconcileBookmarks(local)
    await b.load()
    expect(seen(b.bookmarks.value)).toEqual([[0, 10, 'a']])
    expect(rows).toHaveLength(0)
    await reconcileBookmarks(local)
    expect(rows).toHaveLength(1)
  })

  it('keeps what the listener does while a sync is running', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    let release: (() => void) | undefined
    const merge = local.mergeBookmarks
    const slow = {
      ...local,
      mergeBookmarks: async (...args: Parameters<typeof merge>) => {
        if (args[0] === b.id) await new Promise<void>((r) => (release = r))
        return merge(...args)
      },
    }
    const sync = reconcileBookmarks(slow)
    await vi.waitFor(() => expect(release).toBeDefined())
    online.value = false
    await b.add(0, 99, 'during')
    await b.setNote(b.bookmarks.value[0]!, 'edited')
    release!()
    await sync
    await b.load()
    expect(seen(b.bookmarks.value)).toEqual([
      [0, 10, 'edited'],
      [0, 99, 'during'],
    ])
  })

  it('reads the rows an earlier version stored in the server shape', async () => {
    const id = String(++book)
    const { createStore, set } = await import('idb-keyval')
    await set(
      id,
      [{ id: 5, book_id: +id, track_index: 1, position: 42, note: 'old', created_at: '2026-01-01' }],
      createStore('leerio-bookmarks', 'bookmarks'),
    )
    const b = await open(id)
    expect(seen(b.bookmarks.value)).toEqual([[1, 42, 'old']])
    online.value = false
    await b.remove(b.bookmarks.value[0]!)
    const memory = await readMemoryData()
    expect(memory.bookmarks.find(([k]) => k === id)?.[1]).toEqual([])
  })
})
