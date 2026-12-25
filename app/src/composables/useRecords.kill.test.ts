/** The app is killed at each write to the storage while two devices are being put together, and opened anew. */
import { beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll, storage } from '../test/idbMemory'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(true) }) }))
const online = ref(true)
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }), onReconnectPermanent: vi.fn() }))
const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
const { data } = server
vi.mock('../api', () => ({ api: server.api }))

async function openApp() {
  vi.resetModules()
  const { syncRecords, useRecords } = await import('./useRecords')
  const { useLocalData } = await import('./useLocalData')
  return { sync: syncRecords, records: useRecords(), local: useLocalData() }
}
const quote = (text: string) => ({ text, book: '', author: '', ts: '', bookId: '7' })
const mark = (time: number, note: string) => ({ bookId: '7', track: 0, time, note, ts: '' })

beforeEach(() => {
  clearAll()
  server.reset()
  online.value = true
  storage.beforeWrite = undefined
})

/** Both sides have changed everything: here without a connection, there on another device */
async function apart() {
  const { sync, records, local } = await openApp()
  await records.saveBookRecord('notes', '7', 'Початок')
  await records.addQuote(quote('Перша'))
  await records.addQuote(quote('Друга'))
  await records.addBookmark(mark(5, 'а'))
  const col = await records.addCollection('Дорога', ['1', 'lb:1'])
  await sync()
  online.value = false
  await records.saveBookRecord('notes', '7', 'Початок\nзвідси')
  await records.saveBookRecord('ratings', '7', 5)
  const [first, second] = await records.getQuotes()
  await records.editQuote(first!, 'Перша звідси')
  await records.removeQuote(second!)
  await records.addQuote(quote('Нова'))
  await records.editBookmark({ ...(await local.getBookmarks('7'))[0]!, bookId: '7' }, 'а\nзвідси')
  await records.addBookmark(mark(9, 'б'))
  await records.editCollection(col, { books: ['1', 'lb:1', '2'] })
  await sync()
  server.put('notes', '7', 'Початок\nзвідти')
  server.put('tags', '7', ['дорога'])
  server.change('bookmarks', data.bookmarks[0]!.id, { note: 'а\nзвідти' })
  server.change('collections', data.collections[0]!.id, { books: [1, 3] })
  server.add('quotes', undefined, { text: 'Звідти', book: '', author: '', book_id: 7, ts: '' })
  online.value = true
}

async function outcome() {
  const { sync, records, local } = await openApp()
  await sync()
  await sync()
  const here = {
    notes: await records.getBookRecords('notes'),
    tags: await records.getBookRecords('tags'),
    ratings: await records.getBookRecords('ratings'),
    quotes: (await records.getQuotes()).map((q) => q.text).sort(),
    bookmarks: (await local.getBookmarks('7')).map((b) => b.note).sort(),
    collections: (await records.getCollections()).map(({ name, books }) => [name, books]),
  }
  const there = {
    quotes: data.quotes.map((q) => q.text).sort(),
    bookmarks: data.bookmarks.map((b) => b.note).sort(),
    note: data.notes['7'],
    books: data.collections.map(({ books }) => [...books].sort()),
  }
  return { here, there }
}

it('killed at any moment, it comes to the same', { timeout: 60_000 }, async () => {
  await apart()
  const whole = await outcome()
  expect(whole.there).toEqual({
    quotes: ['Звідти', 'Нова', 'Перша звідси'],
    bookmarks: ['а\nзвідти\nзвідси', 'б'],
    note: 'Початок\nзвідти\nзвідси',
    books: [[1, 2, 3]],
  })
  let killed = true
  let moments = 0
  for (; killed; moments++) {
    clearAll()
    server.reset()
    await apart()
    const { sync } = await openApp()
    let writes = 0
    killed = false
    storage.beforeWrite = () => {
      if (writes++ < moments) return
      killed = true
      return new Promise(() => {})
    }
    await Promise.race([sync(), new Promise((resolve) => setTimeout(resolve, 30))])
    storage.beforeWrite = undefined
    expect(await outcome(), `write ${moments}`).toEqual(whole)
  }
  expect(moments).toBeGreaterThan(15)
})
