import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll } from '../test/idbMemory'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

const loggedIn = ref(true)
const online = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }) }))

const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
const { api, data } = server
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api: server.api }))

const { useBookmarks } = await import('./useBookmarks')
const { useLocalData, readMemoryData } = await import('./useLocalData')
const { syncRecords } = await import('./useRecords')
const local = useLocalData()
const offline = () => Promise.reject(new TypeError('Failed to fetch'))
/** From another device */
const mark = (id: string, track: number, position: number, note: string) =>
  server.add('bookmarks', undefined, { book_id: +id, track_index: track, position, note, created_at: '2026-12-24' })

let book = 100
async function open(id = String(++book)) {
  const b = useBookmarks(ref(id))
  await b.load()
  return { id, ...b }
}
const seen = (list: { track: number; time: number; note: string }[]) => list.map((b) => [b.track, b.time, b.note])

beforeEach(async () => {
  await syncRecords()
  clearAll()
  server.reset()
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
    await syncRecords()
    expect(data.bookmarks.map((r) => r.note).sort()).toEqual(['', 'важно'])
    await b.remove(b.bookmarks.value[1]!)
    expect(seen(b.bookmarks.value)).toEqual([[1, 5, '']])
    await syncRecords()
    expect(data.bookmarks).toHaveLength(1)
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
    mark(b.id, 2, 7, 'from the tablet')
    await syncRecords()
    await vi.waitFor(() => expect(seen(b.bookmarks.value)).toEqual([[2, 7, 'from the tablet']]))
  })

  it('keeps books of the phone away from the server', async () => {
    const b = await open('fs:Book')
    await b.add(0, 10)
    await b.setNote(b.bookmarks.value[0]!, 'x')
    await b.remove(b.bookmarks.value[0]!)
    await syncRecords()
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
    await syncRecords()
    await syncRecords()
    await b.load()
    const expected = [
      [0, 10, 'a2'],
      [0, 30, 'c'],
    ]
    expect(seen(b.bookmarks.value)).toEqual(expected)
    expect(data.bookmarks.map((r) => [r.track_index, r.position, r.note])).toEqual(expected)
  })

  it('takes what another device added, edited and deleted', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    await b.add(0, 20, 'b')
    await syncRecords()
    const [first, second] = data.bookmarks.map(({ id }) => id)
    server.change('bookmarks', first!, { note: 'from the tablet' })
    server.remove('bookmarks', second!)
    mark(b.id, 2, 7, 'new')
    await syncRecords()
    await b.load()
    expect(seen(b.bookmarks.value)).toEqual([
      [0, 10, 'from the tablet'],
      [2, 7, 'new'],
    ])
  })

  it('a note changed on both devices keeps both texts, with a connection and without one', async () => {
    const b = await open()
    await b.add(0, 10, 'початок')
    await syncRecords()
    const { id } = data.bookmarks[0]!
    server.change('bookmarks', id, { note: 'з планшета' })
    await b.setNote(b.bookmarks.value[0]!, 'звідси')
    await syncRecords()
    await b.load()
    expect(data.bookmarks[0]!.note).toBe('з планшета\n\nзвідси')
    expect(seen(b.bookmarks.value)).toEqual([[0, 10, data.bookmarks[0]!.note]])

    online.value = false
    await b.setNote(b.bookmarks.value[0]!, 'без звязку')
    server.change('bookmarks', id, { note: 'знову з планшета' })
    online.value = true
    await syncRecords()
    expect(data.bookmarks[0]!.note).toBe('знову з планшета\n\nбез звязку')
  })

  it('a bookmark deleted on one device and changed on the other stays', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    await b.add(0, 20, 'b')
    await syncRecords()
    online.value = false
    await b.remove(b.bookmarks.value[0]!)
    await b.setNote(b.bookmarks.value[0]!, 'b, змінена тут')
    const [first, second] = data.bookmarks.map(({ id }) => id)
    server.change('bookmarks', first!, { note: 'a, змінена там' })
    server.remove('bookmarks', second!)
    online.value = true
    await syncRecords()
    await b.load()
    const expected = [
      [0, 10, 'a, змінена там'],
      [0, 20, 'b, змінена тут'],
    ]
    expect(seen(b.bookmarks.value)).toEqual(expected)
    expect(data.bookmarks.map((r) => [r.track_index, r.position, r.note])).toEqual(expected)
  })

  it('marks of an earlier version: a deletion is a deletion, a changed note is sent, one unknown there as well', async () => {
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
    data.bookmarks = [row(901, 'x'), row(902, 'x')]
    await syncRecords()
    expect(data.bookmarks).toMatchObject([row(902, 'x, нова'), { position: 903, note: 'x' }])
    expect(await local.getBookmarks(id)).toHaveLength(2)
  })

  it('does not lose a bookmark when the push fails', async () => {
    const b = await open()
    api.addBookmark.mockImplementationOnce(offline).mockImplementationOnce(offline)
    await b.add(0, 10, 'a')
    await syncRecords()
    await b.load()
    expect(seen(b.bookmarks.value)).toEqual([[0, 10, 'a']])
    expect(data.bookmarks).toHaveLength(0)
    await syncRecords()
    expect(data.bookmarks).toHaveLength(1)
  })

  it('keeps what the listener does while a sync is running', async () => {
    const b = await open()
    await b.add(0, 10, 'a')
    await syncRecords()
    let release: (() => void) | undefined
    const pull = api.getAllBookmarksMap.getMockImplementation()!
    api.getAllBookmarksMap.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r))
      return pull()
    })
    const sync = syncRecords()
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

  it('opened to be changed, it was changed and deleted on another device: both texts, and it is there again', async () => {
    const b = await open()
    await b.add(0, 10, 'перша')
    await b.add(0, 20, 'друга')
    await syncRecords()
    const opened = b.bookmarks.value.map((bm) => ({ ...bm }))
    const [first, second] = data.bookmarks.map(({ id }) => id)
    server.change('bookmarks', first!, { note: 'перша\nз планшета' })
    server.remove('bookmarks', second!)
    await syncRecords()
    await b.setNote(opened[0]!, 'перша\nзвідси')
    await b.setNote(opened[1]!, 'друга, далі')
    await syncRecords()
    await b.load()
    const expected = ['перша\nз планшета\nзвідси', 'друга, далі']
    expect(b.bookmarks.value.map(({ note }) => note)).toEqual(expected)
    expect(data.bookmarks.map(({ note }) => note)).toEqual(expected)
  })
})
