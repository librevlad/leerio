import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ref } from 'vue'
import { anotherDevice, clearAll, storage } from '../test/idbMemory'
import type { Collection, Quote } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const isLoggedIn = ref(true)
const isOnline = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline }), onReconnectPermanent: vi.fn() }))

const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
const { api, data } = server
vi.mock('../api', () => ({ api: server.api }))

import { forgetTimes, useLocalData } from './useLocalData'
import { syncRecords, useRecords } from './useRecords'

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
  server.version.old = false
  isLoggedIn.value = true
  isOnline.value = true
})

describe('note, tags, rating', () => {
  it('reach the server, and an empty one deletes it there', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('ratings', '7', 5)
    await syncRecords()
    expect(data.notes).toEqual({ '7': 'Думка' })
    expect(data.ratings['7']!.rating).toBe(5)
    await records.saveBookRecord('notes', '7', '')
    await records.saveBookRecord('ratings', '7', 0)
    await syncRecords()
    expect([data.notes, data.ratings]).toEqual([{}, {}])
  })

  it('written offline, are sent when the connection returns; the rest comes from the server', async () => {
    server.put('notes', '8', 'З іншого телефона')
    isOnline.value = false
    await records.saveBookRecord('notes', '7', 'Нова')
    await syncRecords()
    expect(data.notes['7']).toBeUndefined()
    isOnline.value = true
    await syncRecords()
    expect(await records.getBookRecords('notes')).toEqual({ '7': 'Нова', '8': 'З іншого телефона' })
    expect(data.notes['7']).toBe('Нова')
  })

  it('deleted elsewhere, they go here too, but not those of a book kept on the device', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('notes', 'lb:1', 'Лише тут')
    await syncRecords()
    server.put('notes', '7', '')
    await syncRecords()
    expect(await records.getBookRecords('notes')).toEqual({ 'lb:1': 'Лише тут' })
    expect(data.notes).toEqual({})
  })

  it('stay marked when the server refuses', async () => {
    api.setNote.mockRejectedValueOnce(new Error('500'))
    await records.saveBookRecord('notes', '7', 'Думка')
    await syncRecords(['tags'])
    expect(await records.getBookRecord('notes', '7')).toBe('Думка')
    await syncRecords()
    expect(data.notes).toEqual({ '7': 'Думка' })
  })

  it('a tag is renamed or taken off in every book at once', async () => {
    await records.saveBookRecord('tags', '7', ['дорога', 'класика'])
    await records.saveBookRecord('tags', 'lb:1', ['дорога'])
    await records.renameTag('дорога', 'класика')
    expect(await records.getBookRecords('tags')).toEqual({ '7': ['класика'], 'lb:1': ['класика'] })
    await records.renameTag('класика', '')
    await syncRecords()
    expect(await records.getBookRecords('tags')).toEqual({})
    expect(data.tags).toEqual({})
  })
})

describe('quotes', () => {
  it('are added once, changed and deleted on the server', async () => {
    await Promise.all([records.addQuote(quote('Рядок')), syncRecords(['quotes'])])
    await syncRecords()
    expect(data.quotes).toMatchObject([{ text: 'Рядок', book_id: 7 }])
    const [saved] = await records.getQuotes()
    await records.editQuote(saved!, 'Виправлено')
    await syncRecords()
    expect(data.quotes).toMatchObject([{ text: 'Виправлено' }])
    await records.removeQuote(saved!)
    await syncRecords()
    expect(data.quotes).toEqual([])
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
    expect([await quotes(), data.quotes]).toEqual([[], []])
  })

  it('changed while the first version is on its way, keeps the change', async () => {
    let answer = () => {}
    const add = api.addQuote.getMockImplementation()!
    api.addQuote.mockImplementationOnce(async (q) => {
      await new Promise<void>((resolve) => (answer = resolve))
      return add(q)
    })
    await records.addQuote(quote('Чернетка'))
    await vi.waitFor(() => expect(api.addQuote).toHaveBeenCalled())
    await records.editQuote((await records.getQuotes())[0]!, 'Чистовик')
    answer()
    await syncRecords()
    expect(await quotes()).toEqual(['Чистовик'])
    expect(data.quotes.map((q) => q.text)).toEqual(['Чистовик'])
  })

  it('saved by an earlier version, is matched with its row, not sent again', async () => {
    data.quotes = [{ id: 40, text: 'Рядок', book: 'Кобзар', author: '', ts: '2026-01-01', book_id: null }]
    await local.addQuote({ ...quote('Рядок'), bookId: undefined })
    await syncRecords()
    expect(data.quotes).toHaveLength(1)
    expect(await quotes()).toEqual(['Рядок'])
  })
})

describe('collections', () => {
  it('keep the books of this device next to those of the server', async () => {
    const col = await records.addCollection('Дорога', ['lb:1', '7'])
    await syncRecords()
    expect(data.collections).toMatchObject([{ name: 'Дорога', books: [7] }])
    server.change('collections', data.collections[0]!.id, { books: [8] })
    await syncRecords()
    expect((await records.getCollections())[0]).toMatchObject({ id: col.id, books: ['lb:1', '8'] })
  })

  it('stand in the order set on another device; books of this one keep their places', async () => {
    await records.addCollection('Дорога', ['7', 'lb:1', '8'])
    await syncRecords()
    server.change('collections', data.collections[0]!.id, { books: [8, 7, 9] })
    await syncRecords()
    expect((await records.getCollections())[0]!.books).toEqual(['8', 'lb:1', '7', '9'])
  })

  it('of an earlier version take the server id as their own', async () => {
    data.collections = [{ id: 3, name: 'Стара', books: [7], description: '', created_at: '', updated: null }]
    const old = { id: 3, name: 'Стара', books: [7] as never, description: '', created: '' }
    await local.saveCollection(old)
    await syncRecords()
    expect(await records.getCollections()).toMatchObject([{ id: 3, serverId: 3, books: ['7'] }])
    await records.removeCollection((await records.getCollections())[0]!)
    await syncRecords()
    expect(data.collections).toEqual([])
  })

  it('created once, though the answer to the creation was lost', async () => {
    api.createCollection.mockImplementationOnce(
      async (name: string, books: number[], description?: string, uid?: string) => {
        server.add('collections', uid, { name, books, description: description ?? '', created_at: '', updated: null })
        throw new TypeError('Failed to fetch')
      },
    )
    await records.addCollection('Дорога', ['7'])
    await syncRecords()
    await syncRecords()
    expect(data.collections).toHaveLength(1)
    expect(await records.getCollections()).toMatchObject([{ serverId: data.collections[0]!.id, books: ['7'] }])
  })

  it('a guest keeps everything on the device', async () => {
    isLoggedIn.value = false
    api.createCollection.mockClear()
    await records.addCollection('Гостя')
    await syncRecords()
    expect(api.createCollection).not.toHaveBeenCalled()
    isLoggedIn.value = true
    await syncRecords()
    expect(data.collections).toMatchObject([{ name: 'Гостя' }])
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
  const state = async () => JSON.stringify([data, await local.getRecords('notes'), await quotes()])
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
    expect(data.notes['7']).toBe('Думка з телефона\n\nДумка звідси')
    expect(await records.getBookRecord('notes', '7')).toBe(data.notes['7'])
  })

  it('tags: additions and removals of both count', async () => {
    await records.saveBookRecord('tags', '7', ['дорога', 'класика'])
    await apart(() => records.saveBookRecord('tags', '7', ['дорога', 'вечір']))
    server.put('tags', '7', ['дорога', 'класика', 'школа'])
    await syncRecords()
    expect(data.tags['7']!.sort()).toEqual(['вечір', 'дорога', 'школа'])
  })

  it.each([
    ['newer there', 5, 5],
    ['newer here', -5, 2],
  ])('a rating: the later one, %s', async (_name, minutes, expected) => {
    await syncRecords()
    for (const base of [undefined, 3]) {
      if (base) await records.saveBookRecord('ratings', '7', base)
      await apart(() => records.saveBookRecord('ratings', '7', 2))
      // Rated for the first time on both, or changed on both; the server went on for a while
      const { seen } = (await local.getSyncRow('ratings', '7')) ?? {}
      if (seen) await local.setSyncRow('ratings', '7', { base, seen: seen - 3_600_000, at: Date.now() })
      server.put('ratings', '7', 5, minutes)
      await syncRecords()
      expect(data.ratings['7']!.rating).toBe(expected)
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
    api.getChanges.mockImplementationOnce(async () => {
      const real = new Date(Date.now() - 5 * 3_600_000).toISOString()
      const later = new Date(Date.now() - 5 * 3_600_000 + 60_000).toISOString()
      return { now: real, changes: { ratings: { '7': { updated: later, deleted: false } } } }
    })
    const row = (await local.getSyncRow('ratings', '7'))!
    await local.setSyncRow('ratings', '7', { ...row, seen: 1 })
    data.ratings['7'] = { rating: 5, updated: '' }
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
    expect(Object.keys(data.statuses)).toEqual(['7'])
  })

  it('a status is said to the server once', async () => {
    await records.saveBookRecord('statuses', '7', 'reading')
    await syncRecords()
    api.setBookStatus.mockClear()
    await syncRecords()
    expect(api.setBookStatus).not.toHaveBeenCalled()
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
    expect([data.progress['7'], await local.getProgress('7')]).toEqual([{ pct: 40 }, 40])
  })

  it('a quote: both texts in it, once', async () => {
    await records.addQuote(quote('Рядок'))
    await apart(async () => records.editQuote(await quoteOf('Рядок'), 'Рядок звідси'))
    server.change('quotes', data.quotes[0]!.id, { text: 'Рядок з телефона' })
    await settled()
    expect(data.quotes.map((q) => q.text)).toEqual(['Рядок з телефона звідси'])
    expect(await quotes()).toEqual(['Рядок з телефона звідси'])
  })

  it('a collection: the later name, the books of both', async () => {
    const col = await records.addCollection('Дорога', ['1', '2', 'lb:1'])
    await apart(() => records.editCollection(col, { name: 'Звідси', books: ['1', 'lb:1', '3'] }))
    server.change('collections', data.collections[0]!.id, { name: 'З телефона', books: [1, 2, 4] }, 5)
    await syncRecords()
    expect(data.collections).toMatchObject([{ name: 'З телефона', books: [1, 3, 4] }])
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
    const [first, second] = data.quotes.map((q) => q.id)
    server.remove('quotes', first!)
    server.change('quotes', second!, { text: 'Друга, змінена там' })
    await settled()
    expect(data.notes).toEqual({ '7': 'Змінено тут', '8': 'Змінено там' })
    expect((await quotes()).sort()).toEqual(['Друга, змінена там', 'Перша, змінена тут'])
    expect(data.quotes.map((q) => q.text).sort()).toEqual(['Друга, змінена там', 'Перша, змінена тут'])
  })

  it('a text written on while the server answers is put together once', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await apart(() => records.saveBookRecord('notes', '7', 'Початок тут'))
    server.put('notes', '7', 'Початок там')
    const push = api.setNote.getMockImplementation()!
    const words = [' один', ' два', ' три']
    let typed = 'Початок тут'
    api.setNote.mockImplementation(async (id, text) => {
      const from = typed
      const word = words.shift()
      if (word) await records.saveBookRecord('notes', '7', (typed += word), from)
      return push(id, text)
    })
    for (let i = 0; i < 4; i++) await syncRecords(['notes'])
    api.setNote.mockImplementation(push)
    await settled()
    expect(data.notes['7']).toBe('Початок там тут один два три')
    expect(await records.getBookRecord('notes', '7')).toBe(data.notes['7'])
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
    server.change('quotes', data.quotes[0]!.id, { text: 'Рядок\nз телефона' })
    server.change('collections', data.collections[0]!.id, { books: [1, 2] })
    await syncRecords()
    await records.saveBookRecord('notes', '7', 'Початок\nзвідси', 'Початок')
    await records.saveBookRecord('tags', '7', ['дорога', 'вечір'], ['дорога'])
    await records.editQuote(opened, 'Рядок\nзвідси')
    await records.editCollection(col, { books: ['1', '3'] })
    await settled()
    expect(data.notes['7']).toBe('Початок\nз телефона\nзвідси')
    expect(data.tags['7']!.sort()).toEqual(['вечір', 'дорога', 'школа'])
    expect(data.quotes[0]!.text).toBe('Рядок\nз телефона\nзвідси')
    expect(data.collections[0]!.books.sort()).toEqual([1, 2, 3])
  })

  it('opened here, deleted there, then saved here: it is there again', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.addQuote(quote('Рядок'))
    await syncRecords()
    const opened = await quoteOf('Рядок')
    server.put('notes', '7', '')
    server.remove('quotes', data.quotes[0]!.id)
    await syncRecords()
    expect(await quotes()).toEqual([])
    await records.saveBookRecord('notes', '7', 'Початок і далі', 'Початок')
    await records.editQuote(opened, 'Рядок і далі')
    await settled()
    expect([data.notes['7'], data.quotes[0]!.text]).toEqual(['Початок і далі', 'Рядок і далі'])
  })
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
  /** The server does it, the device does not hear of it */
  function unheard(call: Mock) {
    const work = call.getMockImplementation()!
    call.mockImplementationOnce(async (...args: unknown[]) => {
      await work(...args)
      throw new TypeError('Failed to fetch')
    })
  }

  it('the next change of the same is one more change, not a second text', async () => {
    unheard(api.setNote)
    unheard(api.setRating)
    unheard(api.addQuote)
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.saveBookRecord('ratings', '7', 2)
    await records.addQuote(quote('Рядок'))
    await vi.waitFor(() => expect(data.quotes).toHaveLength(1))
    await syncRecords([])
    await records.saveBookRecord('notes', '7', 'Кінець')
    await records.saveBookRecord('ratings', '7', 5)
    await records.editQuote(await quoteOf('Рядок'), 'Інший')
    await settled()
    expect([data.notes['7'], data.ratings['7']!.rating]).toEqual(['Кінець', 5])
    expect(data.quotes.map((q) => q.text)).toEqual(['Інший'])
  })

  it('what is deleted after it stays deleted', async () => {
    unheard(api.addQuote)
    unheard(api.createCollection)
    unheard(api.setNote)
    await records.saveBookRecord('notes', '7', 'Початок')
    await records.addQuote(quote('Рядок'))
    const col = await records.addCollection('Дорога', ['1'])
    await syncRecords([])
    await records.saveBookRecord('notes', '7', '')
    await records.removeQuote(await quoteOf('Рядок'))
    await records.removeCollection(col)
    await settled()
    expect([data.notes, data.quotes, data.collections]).toEqual([{}, [], []])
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
    notes: data.notes,
    progress: data.progress['7']?.pct,
    quotes: data.quotes.map((q) => q.text).sort(),
    collections: data.collections.map(({ name, books }) => ({ name, books })),
    bookmarks: data.bookmarks.map(({ note }) => note),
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
    expect(data.notes['8']).toBe('Нова там\n\nСьогодні')
  })

  it('a deletion on another device is still one', async () => {
    await yesterdayAndToday()
    server.put('notes', '8', '')
    for (const { id } of server.copy().quotes) server.remove('quotes', id)
    for (const { id } of server.copy().bookmarks) server.remove('bookmarks', id)
    for (const { id } of server.copy().collections) server.remove('collections', id)
    await settled()
    expect(await records.getBookRecords('notes')).toEqual({ '7': 'Учора\nі сьогодні' })
    expect(await kept()).toMatchObject({ quotes: [], collections: [], bookmarks: [] })
  })

  it('a number given to another entry there means nothing', async () => {
    await records.addCollection('Психологія', ['1'])
    await syncRecords()
    server.reset()
    data.lastId = 0
    server.add('collections', undefined, { name: 'Дітям', books: [2], description: '', created_at: '', updated: null })
    await settled()
    const both = [
      { name: 'Дітям', books: ['2'] },
      { name: 'Психологія', books: ['1'] },
    ]
    const now = (await records.getCollections()).map(({ name, books }) => ({ name, books }))
    expect(now.sort((a, b) => a.name.localeCompare(b.name))).toEqual(both)
    expect(data.collections).toHaveLength(2)
  })

  it('books it does not have yet stay in the collection here and reach it later', async () => {
    data.books = [1]
    await records.addCollection('Дорога', ['1', '2'])
    await settled()
    expect((await collection()).books).toEqual(['1', '2'])
    data.books = [1, 2]
    await syncRecords()
    expect(data.collections[0]!.books).toEqual([1, 2])
  })

  it('an earlier version of it: a record that is gone is deleted', async () => {
    server.version.old = true
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.addQuote(quote('Рядок'))
    await records.addCollection('Дорога', ['1'])
    await settled()
    expect(data.quotes).toHaveLength(1)
    await records.saveBookRecord('progress', '7', 40)
    await syncRecords()
    data.notes = {}
    data.quotes = []
    data.progress = {}
    await syncRecords()
    expect([await records.getBookRecords('notes'), await quotes()]).toEqual([{}, []])
    // It never deletes progress
    expect(data.progress).toEqual({ '7': { pct: 40 } })
    // Updated since, it names what it had by number and time: that is the same entry
    server.version.old = false
    data.collections[0]!.uid = `${data.collections[0]!.id} 2026-12-24`
    await settled()
    expect(data.collections).toHaveLength(1)
    expect(await collection()).toMatchObject({ uid: data.collections[0]!.uid })
  })
})

it("a guest signs in: the account's records stay, the guest's come next to them", async () => {
  server.put('notes', '7', 'Заметка акаунта', -60)
  server.put('ratings', '7', 5, -60)
  server.put('statuses', '7', 'done', -60)
  server.put('tags', '7', ['класика'])
  server.add('collections', undefined, { name: 'Полиця', books: [1], description: '', created_at: '', updated: null })
  isLoggedIn.value = false
  await records.saveBookRecord('notes', '7', 'Заметка гостя')
  await records.saveBookRecord('ratings', '7', 1)
  await records.saveBookRecord('statuses', '7', 'want_to_read')
  await records.saveBookRecord('tags', '7', ['дорога'])
  await records.addCollection('Полиця', ['7'])
  await forgetTimes() // as the sign-in does
  isLoggedIn.value = true
  await syncRecords()
  expect(data.notes['7']).toBe('Заметка акаунта\n\nЗаметка гостя')
  expect([data.ratings['7']!.rating, data.statuses['7']!.status]).toEqual([5, 'done'])
  expect(data.tags['7']!.sort()).toEqual(['дорога', 'класика'])
  expect(data.collections).toMatchObject([{ name: 'Полиця', books: [7, 1] }])
  expect(await records.getBookRecords('notes')).toEqual({ '7': data.notes['7'] })
})

/** Two devices, a server that goes back to its copy now and then, connections that break: every word stays somewhere */
it('whatever happens in whatever order, no text is lost and nothing is doubled', { timeout: 60_000 }, async () => {
  /** The connection breaks on the way there or on the way back */
  let breaks: 'there' | 'back' | undefined
  const calls = [api.setNote, api.addQuote, api.updateQuote] as Mock[]
  const works = calls.map((call) => call.getMockImplementation()!)
  calls.forEach((call, i) =>
    call.mockImplementation(async (...args: unknown[]) => {
      const answer = breaks !== 'there' && (await works[i]!(...args))
      if (breaks) throw new TypeError('Failed to fetch')
      return answer
    }),
  )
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
    expect([data.notes['7'] ?? '', ...data.quotes.map((q) => q.text).sort()]).toEqual(here)
    for (const text of written) {
      if (deleted.some((quoted) => quoted.includes(text))) continue
      const times = here.join('|').split(text).length - 1
      const said = `${text} in round ${round}: ${here.join('|')}`
      expect(times, said).toBeGreaterThan(0)
      // With no past in common, the same part may be there twice
      if (round % 2 === 0) expect(times, said).toBe(1)
    }
  }
  calls.forEach((call, i) => call.mockImplementation(works[i]!))
})
