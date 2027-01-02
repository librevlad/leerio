import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { anotherDevice, clearAll, storage } from '../test/idbMemory'
import type { Collection, Quote } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const isLoggedIn = ref(true)
const isOnline = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline }), onReconnectPermanent: vi.fn() }))

const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
const { api } = server
vi.mock('../api', () => ({ api: server.api }))

import { forgetTimes, useLocalData, type BookBookmark } from './useLocalData'
import { useOfflineQueue } from './useOfflineQueue'
import { syncRecords, takeFormerRequests, useRecords } from './useRecords'

const writeRecords = api.writeRecords.getMockImplementation()!
const getRecords = api.getRecords.getMockImplementation()!
/** The server does it, the device does not hear of it */
function unheard(times = 1) {
  for (let i = 0; i < times; i++) {
    api.writeRecords.mockImplementationOnce(async (body) => {
      await writeRecords(body)
      throw new TypeError('Failed to fetch')
    })
  }
}

const local = useLocalData()
const records = useRecords()
const quote = (text: string) => ({ text, book: 'Кобзар', author: 'Шевченко', ts: '2026-12-24', bookId: '7' })
const quotes = async () => (await records.getQuotes()).map((q) => q.text)
const quoteOf = async (text: string) => (await records.getQuotes()).find((q) => q.text === text) as Quote
const collection = async () => (await records.getCollections())[0] as Collection

beforeEach(async () => {
  await syncRecords()
  vi.clearAllMocks()
  clearAll()
  server.reset()
  server.settings.books = null
  isLoggedIn.value = true
  isOnline.value = true
})

describe('a label of a bookmark that was erased', () => {
  const mark = async () => (await local.getBookmarks('7'))[0]! as BookBookmark
  const labels = async () => (await local.getBookmarks('7')).map(({ note }) => note)

  it.each([
    ['online', true],
    ['offline', false],
  ])('%s: does not come back from the server, and goes from the other device', async (_name, online) => {
    const other = anotherDevice()
    await records.addBookmark({ bookId: '7', track: 0, time: 5, note: 'Думка', ts: '' })
    await syncRecords()
    await other.use(() => syncRecords())
    isOnline.value = online
    await records.editBookmark({ ...(await mark()), bookId: '7' }, '')
    await syncRecords()
    expect(await labels()).toEqual([''])
    isOnline.value = true
    await syncRecords()
    await other.use(async () => {
      expect(await labels()).toEqual(['Думка'])
      await syncRecords()
      expect(await labels()).toEqual([''])
      await syncRecords()
    })
    await syncRecords()
    expect([await labels(), server.data.bookmarks.map(({ note }) => note)]).toEqual([[''], ['']])
  })

  it('the answer of the server was lost: it is still erased', async () => {
    await records.addBookmark({ bookId: '7', track: 0, time: 5, note: 'Думка', ts: '' })
    await syncRecords()
    unheard()
    await records.editBookmark({ ...(await mark()), bookId: '7' }, '')
    await syncRecords()
    await syncRecords()
    expect([await labels(), server.data.bookmarks.map(({ note }) => note)]).toEqual([[''], ['']])
  })
})

describe('a book in a folder of the device', () => {
  const BOOK = 'fs:Чалдині - Психологія впливу'

  async function writeAll() {
    await records.saveBookRecord('statuses', BOOK, 'reading')
    await records.saveBookRecord('notes', BOOK, 'Думка')
    await records.saveBookRecord('tags', BOOK, ['дорога'])
    await records.saveBookRecord('ratings', BOOK, 5)
    await records.saveBookRecord('progress', BOOK, 40)
    await records.addBookmark({ bookId: BOOK, track: 3, time: 5, note: 'Тут', ts: '' })
    await records.addQuote({ text: 'Рядок', book: 'Психологія впливу', author: '', ts: '', bookId: BOOK })
    await records.addCollection('Дорога', ['2', 'lb:1', BOOK, '1'])
  }
  const kept = async () => ({
    records: await Promise.all(
      (['statuses', 'notes', 'tags', 'ratings', 'progress'] as const).map((kind) => records.getBookRecord(kind, BOOK)),
    ),
    marks: (await local.getBookmarks(BOOK)).map(({ track, time, note }) => [track, time, note]),
    quotes: (await records.getQuotes()).map(({ text, bookId }) => [text, bookId]),
  })

  it('a guest signs in, the app is installed again: everything comes back with the sign-in', async () => {
    isLoggedIn.value = false
    await writeAll()
    const before = await kept()
    isLoggedIn.value = true
    await syncRecords()
    clearAll()
    await syncRecords()
    expect(await kept()).toEqual(before)
    expect((await collection()).books).toEqual(['2', BOOK, '1'])
    api.writeRecords.mockClear()
    await syncRecords()
    expect(api.writeRecords).not.toHaveBeenCalled()
  })

  it('in a collection it keeps its place, and a book added from files does too', async () => {
    await writeAll()
    await syncRecords()
    expect((await collection()).books).toEqual(['2', 'lb:1', BOOK, '1'])
    expect(server.data.collections).toMatchObject([{ books: [2, BOOK, 1] }])
  })

  it.each([
    ['online', true],
    ['offline', false],
  ])('forgotten %s, it does not come back; its quote stays as text', async (_name, online) => {
    await writeAll()
    await syncRecords()
    isOnline.value = online
    await records.forgetBook(BOOK)
    isOnline.value = true
    await syncRecords()
    await syncRecords()
    const { quotes, collections, ...rest } = server.data
    expect(rest).toEqual({ statuses: {}, notes: {}, tags: {}, ratings: {}, progress: {}, bookmarks: [] })
    expect(quotes).toMatchObject([{ text: 'Рядок' }])
    expect(collections).toMatchObject([{ books: [2, 1] }])
    const { records: here, marks } = await kept()
    expect([here.filter(Boolean), marks]).toEqual([[], []])
  })
})

describe('note, tags, rating', () => {
  it('reach the server, and an empty one deletes it there', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('ratings', '7', 5)
    await syncRecords()
    expect(server.data.notes).toEqual({ '7': 'Думка' })
    expect(server.data.ratings['7']).toBe(5)
    await records.saveBookRecord('notes', '7', '')
    await records.saveBookRecord('ratings', '7', 0)
    await syncRecords()
    expect([server.data.notes, server.data.ratings]).toEqual([{}, {}])
  })

  it('written offline, are sent when the connection returns; the rest comes from the server', async () => {
    server.put('notes', '8', 'З іншого телефона')
    isOnline.value = false
    await records.saveBookRecord('notes', '7', 'Нова')
    await syncRecords()
    expect(server.data.notes['7']).toBeUndefined()
    isOnline.value = true
    await syncRecords()
    expect(await records.getBookRecords('notes')).toEqual({ '7': 'Нова', '8': 'З іншого телефона' })
    expect(server.data.notes['7']).toBe('Нова')
  })

  it('deleted elsewhere, they go here too, but not those of a book kept on the device', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('notes', 'lb:1', 'Лише тут')
    await syncRecords()
    server.put('notes', '7', '')
    await syncRecords()
    expect(await records.getBookRecords('notes')).toEqual({ 'lb:1': 'Лише тут' })
    expect(server.data.notes).toEqual({})
  })

  it('stay marked when the server refuses', async () => {
    api.writeRecords.mockRejectedValueOnce(new Error('500'))
    await records.saveBookRecord('notes', '7', 'Думка')
    await syncRecords(['tags'])
    expect(await records.getBookRecord('notes', '7')).toBe('Думка')
    await syncRecords()
    expect(server.data.notes).toEqual({ '7': 'Думка' })
  })

  it('a tag is renamed or taken off in every book at once', async () => {
    await records.saveBookRecord('tags', '7', ['дорога', 'класика'])
    await records.saveBookRecord('tags', 'lb:1', ['дорога'])
    await records.renameTag('дорога', 'класика')
    expect(await records.getBookRecords('tags')).toEqual({ '7': ['класика'], 'lb:1': ['класика'] })
    await records.renameTag('класика', '')
    await syncRecords()
    expect(await records.getBookRecords('tags')).toEqual({})
    expect(server.data.tags).toEqual({})
  })
})

describe('quotes of a book in a folder', () => {
  const FOLDER = 'fs:Кобзар'
  const linkHere = async () => (await records.getQuotes()).map(({ bookId }) => bookId)

  it('sent by an earlier version without the book, they are tied to it', async () => {
    server.keep('quotes', 'u1', { ...quote('Рядок'), book_id: null })
    await useLocalData().saveQuote({ ...quote('Рядок'), bookId: FOLDER, id: 1, uid: 'u1', base: 'Рядок' })
    await syncRecords(['quotes'])
    expect(server.data.quotes).toMatchObject([{ text: 'Рядок', book_id: FOLDER }])
    server.api.writeRecords.mockClear()
    await syncRecords(['quotes'])
    expect(server.api.writeRecords).not.toHaveBeenCalled()
  })

  it('the book is deleted: nowhere are they tied to it', async () => {
    await records.addQuote({ ...quote('Рядок'), bookId: FOLDER })
    await syncRecords(['quotes'])
    await records.forgetBook(FOLDER)
    await syncRecords(['quotes'])
    expect(server.data.quotes).toMatchObject([{ text: 'Рядок', book_id: null }])
    expect(await linkHere()).toEqual([undefined])
  })

  it('an old copy of the database, where they were not tied yet, is no deletion', async () => {
    await records.addQuote({ ...quote('Рядок'), bookId: undefined })
    await syncRecords(['quotes'])
    const copy = server.copy()
    await useLocalData().saveQuote({ ...(await quoteOf('Рядок')), bookId: FOLDER })
    await syncRecords(['quotes'])
    expect(server.data.quotes).toMatchObject([{ book_id: FOLDER }])
    server.putBack(copy)
    await syncRecords(['quotes'])
    expect(await linkHere()).toEqual([FOLDER])
    expect(server.data.quotes).toMatchObject([{ book_id: FOLDER }])
  })

  it('the book is deleted on another device: it is not tied again', async () => {
    await records.addQuote({ ...quote('Рядок'), bookId: FOLDER })
    await syncRecords(['quotes'])
    server.keep('quotes', (await quoteOf('Рядок')).uid!, { ...quote('Рядок'), book_id: null })
    await syncRecords(['quotes'])
    expect(await linkHere()).toEqual([undefined])
    expect(server.data.quotes).toMatchObject([{ book_id: null }])
  })
})

describe('quotes', () => {
  it('are added once, changed and deleted on the server', async () => {
    await Promise.all([records.addQuote(quote('Рядок')), syncRecords(['quotes'])])
    await syncRecords()
    expect(server.data.quotes).toMatchObject([{ text: 'Рядок', book_id: 7 }])
    const [saved] = await records.getQuotes()
    await records.editQuote(saved!, 'Виправлено')
    await syncRecords()
    expect(server.data.quotes).toMatchObject([{ text: 'Виправлено' }])
    await records.removeQuote(saved!)
    await syncRecords()
    expect(server.data.quotes).toEqual([])
    expect(await local.storedQuotes()).toEqual([])
  })

  it('deleted offline, is gone at once and does not come back', async () => {
    await records.addQuote(quote('Рядок'))
    await syncRecords()
    isOnline.value = false
    await records.removeQuote((await records.getQuotes())[0]!)
    expect(await quotes()).toEqual([])
    isOnline.value = true
    await syncRecords()
    expect([await quotes(), server.data.quotes]).toEqual([[], []])
  })

  it('changed while the first version is on its way, keeps the change', async () => {
    let answer = () => {}
    const write = api.writeRecords.getMockImplementation()!
    api.writeRecords.mockImplementationOnce(async (body) => {
      await new Promise<void>((resolve) => (answer = resolve))
      return write(body)
    })
    await records.addQuote(quote('Чернетка'))
    await vi.waitFor(() => expect(api.writeRecords).toHaveBeenCalled())
    await records.editQuote((await records.getQuotes())[0]!, 'Чистовик')
    answer()
    await syncRecords()
    expect(await quotes()).toEqual(['Чистовик'])
    expect(server.data.quotes.map((q) => q.text)).toEqual(['Чистовик'])
  })

  it('saved by an earlier version, is matched with its row, not sent again', async () => {
    server.keep('quotes', '40 2026-01-01', { ...quote('Рядок'), book_id: null })
    await local.addQuote({ ...quote('Рядок'), bookId: undefined })
    await syncRecords()
    expect(server.data.quotes).toHaveLength(1)
    expect(await quotes()).toEqual(['Рядок'])
  })
})

describe('collections', () => {
  it('keep the books of this device next to those of the server', async () => {
    const col = await records.addCollection('Дорога', ['lb:1', '7'])
    await syncRecords()
    expect(server.data.collections).toMatchObject([{ name: 'Дорога', books: [7] }])
    server.change('collections', server.data.collections[0]!, { books: [8] })
    await syncRecords()
    expect((await records.getCollections())[0]).toMatchObject({ id: col.id, books: ['lb:1', '8'] })
  })

  it('stand in the order set on another device; books of this one keep their places', async () => {
    await records.addCollection('Дорога', ['7', 'lb:1', '8'])
    await syncRecords()
    server.change('collections', server.data.collections[0]!, { books: [8, 7, 9] })
    await syncRecords()
    expect((await records.getCollections())[0]!.books).toEqual(['8', 'lb:1', '7', '9'])
  })

  it('of an earlier version have the number the server gave them', async () => {
    server.keep('collections', '3 2026-01-01', { name: 'Стара', books: [7], description: '', ts: '2026-01-01' })
    const old = { id: 3, name: 'Перейменована', books: [7] as never, description: '', created: '2026-02-02' }
    await local.saveCollection(old)
    await syncRecords()
    expect(await records.getCollections()).toMatchObject([{ id: 3, books: ['7'] }])
    await records.removeCollection((await records.getCollections())[0]!)
    await syncRecords()
    expect(server.data.collections).toEqual([])
  })

  it('created once, though the answer to the creation was lost', async () => {
    unheard()
    await records.addCollection('Дорога', ['7'])
    await syncRecords()
    await syncRecords()
    expect(server.data.collections).toHaveLength(1)
    expect(await records.getCollections()).toMatchObject([{ uid: server.data.collections[0]!.uid, books: ['7'] }])
  })

  it('a guest keeps everything on the device', async () => {
    isLoggedIn.value = false
    api.writeRecords.mockClear()
    await records.addCollection('Гостя')
    await syncRecords()
    expect(api.writeRecords).not.toHaveBeenCalled()
    isLoggedIn.value = true
    await syncRecords()
    expect(server.data.collections).toMatchObject([{ name: 'Гостя' }])
  })
})

/** Both devices have the same, then this one is changed without a connection */
async function apart(change: () => Promise<unknown>) {
  await syncRecords()
  isOnline.value = false
  await change()
  await syncRecords()
  isOnline.value = true
}
/** Twice: the second time there is nothing left to do */
async function settled() {
  const state = async () => JSON.stringify([server.data, await local.getRecords('notes'), await quotes()])
  await syncRecords()
  const before = await state()
  await syncRecords()
  expect(await state()).toBe(before)
}

describe('changed on two devices', () => {
  it('a note: both texts stay, on both sides', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await apart(() => records.saveBookRecord('notes', '7', 'Думка звідси'))
    server.put('notes', '7', 'Думка з телефона')
    await settled()
    expect(server.data.notes['7']).toBe('Думка з телефона\n\nДумка звідси')
    expect(await records.getBookRecord('notes', '7')).toBe(server.data.notes['7'])
  })

  it('tags: additions and removals of both count', async () => {
    await records.saveBookRecord('tags', '7', ['дорога', 'класика'])
    await apart(() => records.saveBookRecord('tags', '7', ['дорога', 'вечір']))
    server.put('tags', '7', ['дорога', 'класика', 'школа'])
    await syncRecords()
    expect(server.data.tags['7']!.sort()).toEqual(['вечір', 'дорога', 'школа'])
  })

  it.each([
    ['newer there', 5, 5],
    ['newer here', -5, 2],
  ])('a rating: the later one, %s', async (_name, minutes, expected) => {
    await syncRecords()
    for (const base of [undefined, 3]) {
      if (base) await records.saveBookRecord('ratings', '7', base)
      await apart(() => records.saveBookRecord('ratings', '7', 2))
      server.put('ratings', '7', 5, minutes)
      await syncRecords()
      expect(server.data.ratings['7']).toBe(expected)
      expect(await records.getBookRecord('ratings', '7')).toBe(expected)
      await records.saveBookRecord('ratings', '7', 0)
      server.reset()
      clearAll()
    }
  })

  it('a wrong clock of this device decides nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 3_600_000 })
    await records.saveBookRecord('ratings', '7', 3)
    await apart(() => records.saveBookRecord('ratings', '7', 2))
    vi.useRealTimers()
    server.put('ratings', '7', 5, 1)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 3_600_000 })
    api.getRecords.mockImplementationOnce(async (kinds) => {
      vi.useRealTimers()
      const answer = await getRecords(kinds)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 3_600_000 })
      return { ...answer, now: new Date(Date.now() - 5 * 3_600_000).toISOString() }
    })
    await syncRecords(['ratings'])
    vi.useRealTimers()
    expect(await records.getBookRecord('ratings', '7')).toBe(5)
  })

  it('a status: the later one; taken off there, it does not come back', async () => {
    await records.saveBookRecord('statuses', '7', 'reading')
    await records.saveBookRecord('statuses', '8', 'reading')
    await apart(() => records.saveBookRecord('statuses', '7', 'paused'))
    server.put('statuses', '7', 'done', 5)
    server.put('statuses', '8', '')
    await syncRecords()
    expect(await records.getBookRecords('statuses')).toEqual({ '7': 'done' })
    expect(Object.keys(server.data.statuses)).toEqual(['7'])
  })

  it('a status is said to the server once', async () => {
    await records.saveBookRecord('statuses', '7', 'reading')
    await syncRecords()
    api.writeRecords.mockClear()
    await syncRecords()
    expect(api.writeRecords).not.toHaveBeenCalled()
  })

  it('progress: where one went on, it is taken from there; where both did, the further one', async () => {
    await records.saveBookRecord('progress', '7', 100)
    await syncRecords()
    // The status "listened" was taken off on the server
    server.put('progress', '7', 20)
    await syncRecords()
    expect(await local.getProgress('7')).toBe(20)
    await apart(() => local.setProgress('7', 40))
    server.put('progress', '7', 30)
    await settled()
    expect([server.data.progress['7'], await local.getProgress('7')]).toEqual([40, 40])
  })

  it('a quote: both texts in it, once', async () => {
    await records.addQuote(quote('Рядок'))
    await apart(async () => records.editQuote(await quoteOf('Рядок'), 'Рядок звідси'))
    server.change('quotes', server.data.quotes[0]!, { text: 'Рядок з телефона' })
    await settled()
    expect(server.data.quotes.map((q) => q.text)).toEqual(['Рядок з телефона звідси'])
    expect(await quotes()).toEqual(['Рядок з телефона звідси'])
  })

  it('a collection: the later name, the books of both', async () => {
    const col = await records.addCollection('Дорога', ['1', '2', 'lb:1'])
    await apart(() => records.editCollection(col, { name: 'Звідси', books: ['1', 'lb:1', '3'] }))
    server.change('collections', server.data.collections[0]!, { name: 'З телефона', books: [1, 2, 4] }, 5)
    await syncRecords()
    expect(server.data.collections).toMatchObject([{ name: 'З телефона', books: [1, 3, 4] }])
    expect(await records.getCollections()).toMatchObject([{ name: 'З телефона', books: ['1', 'lb:1', '3', '4'] }])
  })

  it('changed on one and deleted on the other, stays', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.saveBookRecord('notes', '8', 'Початок')
    await records.addQuote(quote('Перша'))
    await records.addQuote(quote('Друга'))
    await apart(async () => {
      await records.saveBookRecord('notes', '7', 'Змінено тут')
      await records.saveBookRecord('notes', '8', '')
      await records.editQuote(await quoteOf('Перша'), 'Перша, змінена тут')
      await records.removeQuote(await quoteOf('Друга'))
    })
    server.put('notes', '7', '')
    server.put('notes', '8', 'Змінено там')
    const [first, second] = server.data.quotes
    server.remove('quotes', first!)
    server.change('quotes', second!, { text: 'Друга, змінена там' })
    await settled()
    expect(server.data.notes).toEqual({ '7': 'Змінено тут', '8': 'Змінено там' })
    expect((await quotes()).sort()).toEqual(['Друга, змінена там', 'Перша, змінена тут'])
    expect(server.data.quotes.map((q) => q.text).sort()).toEqual(['Друга, змінена там', 'Перша, змінена тут'])
  })

  it('a text written on while the server answers is put together once', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await apart(() => records.saveBookRecord('notes', '7', 'Початок тут'))
    server.put('notes', '7', 'Початок там')
    const words = [' один', ' два', ' три']
    let typed = 'Початок тут'
    api.writeRecords.mockImplementation(async (body) => {
      const from = typed
      const word = words.shift()
      if (word) await records.saveBookRecord('notes', '7', (typed += word), from)
      return writeRecords(body)
    })
    for (let i = 0; i < 4; i++) await syncRecords(['notes'])
    api.writeRecords.mockImplementation(writeRecords)
    await settled()
    expect(server.data.notes['7']).toBe('Початок там тут один два три')
    expect(await records.getBookRecord('notes', '7')).toBe(server.data.notes['7'])
  })

  it('opened here, changed there, then saved here: the change from there stays', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.saveBookRecord('tags', '7', ['дорога'])
    await records.addQuote(quote('Рядок'))
    const col = await records.addCollection('Дорога', ['1'])
    await syncRecords()
    const opened = await quoteOf('Рядок')
    server.put('notes', '7', 'Початок\nз телефона')
    server.put('tags', '7', ['дорога', 'школа'])
    server.change('quotes', server.data.quotes[0]!, { text: 'Рядок\nз телефона' })
    server.change('collections', server.data.collections[0]!, { books: [1, 2] })
    await syncRecords()
    await records.saveBookRecord('notes', '7', 'Початок\nзвідси', 'Початок')
    await records.saveBookRecord('tags', '7', ['дорога', 'вечір'], ['дорога'])
    await records.editQuote(opened, 'Рядок\nзвідси')
    await records.editCollection(col, { books: ['1', '3'] })
    await settled()
    expect(server.data.notes['7']).toBe('Початок\nз телефона\nзвідси')
    expect(server.data.tags['7']!.sort()).toEqual(['вечір', 'дорога', 'школа'])
    expect(server.data.quotes[0]!.text).toBe('Рядок\nз телефона\nзвідси')
    expect(server.data.collections[0]!.books.sort()).toEqual([1, 2, 3])
  })

  it('opened here, deleted there, then saved here: it is there again', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.addQuote(quote('Рядок'))
    await syncRecords()
    const opened = await quoteOf('Рядок')
    server.put('notes', '7', '')
    server.remove('quotes', server.data.quotes[0]!)
    await syncRecords()
    expect(await quotes()).toEqual([])
    await records.saveBookRecord('notes', '7', 'Початок і далі', 'Початок')
    await records.editQuote(opened, 'Рядок і далі')
    await settled()
    expect([server.data.notes['7'], server.data.quotes[0]!.text]).toEqual(['Початок і далі', 'Рядок і далі'])
  })
})

describe('changes an earlier version has not sent', () => {
  const former = (number: number) => `${number} 2026-12-24`
  /** What 34cce6c keeps: numbers of the server, and marks of what it has not heard of */
  async function keptByEarlierVersion() {
    const { createStore, set } = await import('../test/idbMemory')
    const pending = createStore('leerio-pending')
    for (const kind of ['notes', 'tags', 'ratings']) await set(`${kind}:7`, Date.now(), pending)
    await local.setRecord('notes', '7', 'Думка, далі')
    await local.setRecord('tags', '7', ['дорога', 'вечір'])
    await local.setRecord('ratings', '7', 5)
    const quotes = createStore('leerio-quotes')
    const kept = (serverId: number, text: string, more: object) => ({ ...quote(text), id: serverId, serverId, ...more })
    await set('40', kept(40, 'Рядок, виправлений', { dirty: true }), quotes)
    await set('41', kept(41, 'Зайва', { deleted: true }), quotes)
    const col = {
      id: 5,
      serverId: 5,
      name: 'Нова назва',
      description: '',
      books: [7],
      created: '2026-12-24',
      dirty: true,
    }
    await set('5', col, createStore('leerio-collections'))

    server.keep('notes', '7', 'Думка')
    server.keep('tags', '7', ['дорога'])
    server.keep('ratings', '7', 2)
    server.keep('quotes', former(40), { ...quote('Рядок'), book_id: 7 })
    server.keep('quotes', former(41), { ...quote('Зайва'), book_id: 7 })
    server.keep('collections', former(5), { name: 'Стара назва', description: '', books: [7], ts: '2026-12-24' })
  }

  it('reach the server: the texts, the rating, the name; what was deleted does not come back', async () => {
    await keptByEarlierVersion()
    await syncRecords()
    const { notes, tags, ratings, collections } = server.data
    expect(notes['7']).toContain('Думка, далі')
    expect(tags['7']!.sort()).toEqual(['вечір', 'дорога'])
    expect(ratings).toEqual({ '7': 5 })
    expect(collections).toMatchObject([{ name: 'Нова назва', books: [7] }])
    expect(server.data.quotes).toHaveLength(1)
    expect(server.data.quotes[0]!.text).toContain('Рядок, виправлений')
    expect(await quotes()).toEqual([server.data.quotes[0]!.text])
    api.writeRecords.mockClear()
    await syncRecords()
    expect(api.writeRecords).not.toHaveBeenCalled()
  })

  it('its requests kept for later become changes made here, and none of them is sent as it was', async () => {
    const queue = useOfflineQueue()
    server.keep('notes', '7', 'Стерта тут')
    server.keep('notes', '9', 'Стара')
    server.keep('ratings', '7', 2)
    server.keep('quotes', former(41), { ...quote('Зайва'), book_id: 7 })
    queue.enqueue('DELETE', '/api/books/7/notes')
    queue.enqueue('PUT', '/api/user/rating/7', { rating: 4 })
    queue.enqueue('PUT', '/api/books/8/progress', { pct: 30 })
    queue.enqueue('DELETE', '/api/quotes/41')
    queue.enqueue('POST', '/api/quotes', { text: 'є у списку' })
    queue.enqueue('PUT', '/api/user/settings', { yearly_goal: 5 })
    await takeFormerRequests()
    await syncRecords()
    const { notes, ratings, progress } = server.data
    expect({ notes, ratings, progress }).toEqual({
      notes: { '9': 'Стара' },
      ratings: { '7': 4 },
      progress: { '8': 30 },
    })
    expect(server.data.quotes).toEqual([])
    expect(queue.find(/./).map(({ url }) => url)).toEqual(['/api/user/settings'])
  })
})

it('a thousand records of a guest go in a few requests', async () => {
  isLoggedIn.value = false
  for (let i = 1; i <= 1000; i++) await local.setRecord('notes', String(i), `Думка ${i}`)
  isLoggedIn.value = true
  await syncRecords()
  expect(Object.keys(server.data.notes)).toHaveLength(1000)
  expect(api.writeRecords.mock.calls.length + api.getRecords.mock.calls.length).toBeLessThan(10)
})

it('a book marked as finished stays at 100, whatever the player says', async () => {
  await records.saveBookRecord('statuses', '7', 'done')
  await records.saveBookRecord('progress', '7', 100)
  await local.setProgress('7', 42)
  await syncRecords()
  expect([await local.getProgress('7'), server.data.progress]).toEqual([100, { '7': 100 }])
})

it.each(['7', 'fs:Кобзар'])('%s started over without a connection: the other device learns of it', async (book) => {
  await records.saveBookRecord('statuses', book, 'done')
  await records.saveBookRecord('progress', book, 100)
  await syncRecords()
  const other = anotherDevice()
  await other.use(async () => {
    await syncRecords()
    isOnline.value = false
    await records.saveBookRecord('statuses', book, 'reading')
    await local.setProgress(book, 3)
    isOnline.value = true
    await syncRecords()
  })
  await syncRecords()
  expect([await records.getBookRecord('statuses', book), await local.getProgress(book)]).toEqual(['reading', 3])
})

it('with nothing changed, a sync writes nothing', async () => {
  await records.saveBookRecord('notes', '7', 'Думка')
  await records.addQuote(quote('Рядок'))
  await records.addCollection('Дорога', ['lb:1', '7'])
  await records.addBookmark({ bookId: '7', track: 1, time: 5, note: '', ts: '' })
  await syncRecords()
  await syncRecords()
  const wrote = vi.fn()
  storage.beforeWrite = wrote
  await syncRecords()
  storage.beforeWrite = undefined
  expect(wrote).not.toHaveBeenCalled()
})

describe('an answer lost on its way', () => {
  it('the next change of the same is one more change, not a second text', async () => {
    unheard(3)
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.saveBookRecord('ratings', '7', 2)
    await records.addQuote(quote('Рядок'))
    await vi.waitFor(() => expect(server.data.quotes).toHaveLength(1))
    await syncRecords([])
    await records.saveBookRecord('notes', '7', 'Кінець')
    await records.saveBookRecord('ratings', '7', 5)
    await records.editQuote(await quoteOf('Рядок'), 'Інший')
    await settled()
    expect([server.data.notes['7'], server.data.ratings['7']]).toEqual(['Кінець', 5])
    expect(server.data.quotes.map((q) => q.text)).toEqual(['Інший'])
  })

  it('what is deleted after it stays deleted', async () => {
    unheard(3)
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.addQuote(quote('Рядок'))
    const col = await records.addCollection('Дорога', ['1'])
    await syncRecords([])
    await records.saveBookRecord('notes', '7', '')
    await records.removeQuote(await quoteOf('Рядок'))
    await records.removeCollection(col)
    await settled()
    expect([server.data.notes, server.data.quotes, server.data.collections]).toEqual([{}, [], []])
    expect([await records.getBookRecords('notes'), await quotes()]).toEqual([{}, []])
  })
})

describe('the server is not what it was', () => {
  async function yesterdayAndToday() {
    await records.saveBookRecord('notes', '7', 'Учора')
    await records.saveBookRecord('statuses', '7', 'reading')
    await records.saveBookRecord('progress', '7', 20)
    await records.saveBookRecord('tags', '9', ['старий'])
    await records.addQuote(quote('Учорашня'))
    await records.addQuote(quote('Зайва'))
    await syncRecords()
    const copy = server.copy()
    await records.saveBookRecord('notes', '7', 'Учора\nі сьогодні')
    await records.saveBookRecord('notes', '8', 'Сьогодні')
    await records.saveBookRecord('statuses', '7', 'done')
    await records.saveBookRecord('progress', '7', 90)
    await records.saveBookRecord('ratings', '7', 5)
    await records.saveBookRecord('tags', '7', ['дорога'])
    await records.saveBookRecord('tags', '9', [])
    await records.addQuote(quote('Сьогоднішня'))
    await records.editQuote(await quoteOf('Учорашня'), 'Учорашня, виправлена')
    await records.removeQuote(await quoteOf('Зайва'))
    await records.addCollection('Дорога', ['7', 'lb:1'])
    await records.addBookmark({ bookId: '7', track: 1, time: 5, note: 'тут', ts: '' })
    await syncRecords()
    return copy
  }
  const kept = async () => ({
    records: await Promise.all(
      (['notes', 'statuses', 'progress', 'ratings', 'tags'] as const).map((kind) => records.getBookRecords(kind)),
    ),
    quotes: (await quotes()).sort(),
    collections: (await records.getCollections()).map(({ name, books }) => ({ name, books })),
    bookmarks: (await local.getBookmarks('7')).map(({ track, time, note }) => ({ track, time, note })),
  })
  const onServer = () => ({
    notes: server.data.notes,
    progress: server.data.progress['7'],
    quotes: server.data.quotes.map((q) => q.text).sort(),
    collections: server.data.collections.map(({ name, books }) => ({ name, books })),
    bookmarks: server.data.bookmarks.map(({ note }) => note),
  })

  it.each([
    ['an empty one', () => server.reset()],
    ['a copy of yesterday', (copy: ReturnType<typeof server.copy>) => server.putBack(copy)],
  ])('%s: nothing goes from the device, and the server gets it all', async (_name, replace) => {
    const copy = await yesterdayAndToday()
    const [here, there] = [await kept(), structuredClone(onServer())]
    replace(copy)
    await settled()
    expect(await kept()).toEqual(here)
    expect(onServer()).toEqual(there)
  })

  it('what is written there after the copy was put back counts', async () => {
    const copy = await yesterdayAndToday()
    server.putBack(copy)
    server.put('statuses', '7', 'paused')
    server.put('notes', '8', 'Нова там')
    await settled()
    expect(await records.getBookRecord('statuses', '7')).toBe('paused')
    expect(server.data.notes['8']).toBe('Нова там\n\nСьогодні')
  })

  it('a deletion on another device is still one', async () => {
    await yesterdayAndToday()
    server.put('notes', '8', '')
    for (const entry of server.data.quotes) server.remove('quotes', entry)
    for (const entry of server.data.bookmarks) server.remove('bookmarks', entry)
    for (const entry of server.data.collections) server.remove('collections', entry)
    await settled()
    expect(await records.getBookRecords('notes')).toEqual({ '7': 'Учора\nі сьогодні' })
    expect(await kept()).toMatchObject({ quotes: [], collections: [], bookmarks: [] })
  })

  it('books it does not have yet stay in the collection here and reach it later', async () => {
    server.settings.books = [1]
    await records.addCollection('Дорога', ['1', '2'])
    await settled()
    expect((await collection()).books).toEqual(['1', '2'])
    server.settings.books = [1, 2]
    await syncRecords()
    expect(server.data.collections[0]!.books).toEqual([1, 2])
  })
})

it("a guest signs in: the account's records stay, the guest's come next to them", async () => {
  server.put('notes', '7', 'Заметка акаунта', -60)
  server.put('ratings', '7', 5, -60)
  server.put('statuses', '7', 'done', -60)
  server.put('tags', '7', ['класика'])
  server.add('collections', { name: 'Полиця', books: [1] })
  isLoggedIn.value = false
  await records.saveBookRecord('notes', '7', 'Заметка гостя')
  await records.saveBookRecord('ratings', '7', 1)
  await records.saveBookRecord('statuses', '7', 'want_to_read')
  await records.saveBookRecord('tags', '7', ['дорога'])
  await records.addCollection('Полиця', ['7'])
  await forgetTimes() // as the sign-in does
  isLoggedIn.value = true
  await syncRecords()
  expect(server.data.notes['7']).toBe('Заметка акаунта\n\nЗаметка гостя')
  expect([server.data.ratings['7'], server.data.statuses['7']]).toEqual([5, 'done'])
  expect(server.data.tags['7']!.sort()).toEqual(['дорога', 'класика'])
  expect(server.data.collections).toMatchObject([{ name: 'Полиця', books: [7, 1] }])
  expect(await records.getBookRecords('notes')).toEqual({ '7': server.data.notes['7'] })
})

/** Two devices, a server that goes back to its copy now and then, connections that break: every word stays somewhere */
it('whatever happens in whatever order, no text is lost and nothing is doubled', { timeout: 60_000 }, async () => {
  /** The connection breaks on the way there or on the way back */
  let breaks: 'there' | 'back' | undefined
  api.writeRecords.mockImplementation(async (body) => {
    const answer = breaks !== 'there' && (await writeRecords(body))
    if (breaks || !answer) throw new TypeError('Failed to fetch')
    return answer
  })
  let seed = 11
  const roll = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n)
  for (let round = 0; round < 100; round++) {
    clearAll()
    server.reset()
    const second = anotherDevice()
    let copy = server.copy()
    let word = 0
    const written: string[] = []
    const deleted: string[] = []
    const act = async () => {
      isOnline.value = roll(3) > 0
      breaks = ([undefined, undefined, 'there', 'back'] as const)[roll(4)]
      const [some] = await records.getQuotes()
      const text = `w${word++};`
      const remove = some && roll(6) === 0
      if (remove) {
        await records.removeQuote(some)
        // It may still live where it was changed meanwhile
        deleted.push(some.text)
      } else if (roll(2)) {
        const now = (await records.getBookRecord('notes', '7')) ?? ''
        await records.saveBookRecord('notes', '7', roll(2) ? `${now} ${text}`.trim() : `${text}\n${now}`.trim(), now)
      } else if (some && roll(3)) await records.editQuote(some, `${some.text} ${text}`)
      else await records.addQuote(quote(text))
      if (!remove) written.push(text)
      await syncRecords()
      isOnline.value = true
      breaks = undefined
    }
    for (let step = 0; step < 12; step++) {
      await (roll(2) ? act() : second.use(act))
      if (roll(6) === 0) copy = server.copy()
      const restored = round % 2 === 1
      if (restored && roll(6) === 0) server.putBack(copy)
      if (restored && roll(12) === 0) server.reset()
    }
    for (let i = 0; i < 2; i++) {
      await syncRecords()
      await second.use(() => syncRecords())
    }
    const texts = async () => [(await records.getBookRecord('notes', '7')) ?? '', ...(await quotes()).sort()]
    await syncRecords()
    const here = await texts()
    expect(await second.use(texts)).toEqual(here)
    expect([server.data.notes['7'] ?? '', ...server.data.quotes.map((q) => q.text).sort()]).toEqual(here)
    for (const text of written) {
      if (deleted.some((quoted) => quoted.includes(text))) continue
      const times = here.join('|').split(text).length - 1
      const said = `${text} in round ${round}: ${here.join('|')}`
      expect(times, said).toBeGreaterThan(0)
      // With no past in common, the same part may be there twice
      if (round % 2 === 0) expect(times, said).toBe(1)
    }
  }
  api.writeRecords.mockImplementation(writeRecords)
})
