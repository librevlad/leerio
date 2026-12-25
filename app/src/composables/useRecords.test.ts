import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll } from '../test/idbMemory'
import type { ServerCollection, ServerQuote } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const isLoggedIn = ref(true)
const isOnline = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline }), onReconnectPermanent: vi.fn() }))

/** The server's side: what it holds, and the same answers */
const server = vi.hoisted(() => ({
  statuses: {} as Record<string, { status: string; updated: string }>,
  notes: {} as Record<string, string>,
  tags: {} as Record<string, string[]>,
  ratings: {} as Record<string, { rating: number; updated: string }>,
  quotes: [] as ServerQuote[],
  collections: [] as ServerCollection[],
  nextId: 1,
}))
const api = vi.hoisted(() => {
  const withId = (list: { id: number }[], id: number) => {
    const row = list.find((r) => r.id === id)
    if (!row) throw new Error('404')
    return row
  }
  const drop = (list: { id: number }[], id: number) => void list.splice(list.indexOf(withId(list, id)), 1)
  /** As SQLite writes it: UTC without saying so */
  const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19)
  return {
    getAllBookStatuses: vi.fn(async () => structuredClone(server.statuses)),
    setBookStatus: vi.fn(async (id: string, status: string) => void (server.statuses[id] = { status, updated: now() })),
    removeBookStatus: vi.fn(async (id: string) => void delete server.statuses[id]),
    getAllNotesMap: vi.fn(async () => ({ ...server.notes })),
    setNote: vi.fn(async (id: string, text: string) => void (server.notes[id] = text)),
    deleteNote: vi.fn(async (id: string) => void delete server.notes[id]),
    getAllTagsMap: vi.fn(async () => structuredClone(server.tags)),
    setTags: vi.fn(async (id: string, tags: string[]) => {
      if (tags.length) server.tags[id] = tags
      else delete server.tags[id]
    }),
    getAllRatingsMap: vi.fn(async () => structuredClone(server.ratings)),
    setRating: vi.fn(async (id: string, rating: number) => {
      if (rating) server.ratings[id] = { rating, updated: now() }
      else delete server.ratings[id]
    }),
    getQuotes: vi.fn(async () => structuredClone(server.quotes)),
    addQuote: vi.fn(async (quote: Omit<ServerQuote, 'id' | 'ts'>) => {
      const row = { ...quote, id: server.nextId++, ts: '2026-12-24' }
      server.quotes.push(row)
      return row
    }),
    updateQuote: vi.fn(async (id: number, text: string) => void Object.assign(withId(server.quotes, id), { text })),
    deleteQuote: vi.fn(async (id: number) => drop(server.quotes, id)),
    getCollections: vi.fn(async () => structuredClone(server.collections)),
    createCollection: vi.fn(async (name: string, books: number[], description: string) => {
      const row = { id: server.nextId++, name, books, description, created_at: '2026-12-24', updated: now() }
      server.collections.push(row)
      return row
    }),
    updateCollection: vi.fn(async (id: number, name: string, books: number[], description: string) => {
      Object.assign(withId(server.collections, id), { name, books, description, updated: now() })
    }),
    deleteCollection: vi.fn(async (id: number) => drop(server.collections, id)),
  }
})
vi.mock('../api', () => ({ api }))

import { useLocalData } from './useLocalData'
import { syncRecords, useRecords } from './useRecords'

const local = useLocalData()
const records = useRecords()
const quote = (text: string) => ({ text, book: 'Кобзар', author: 'Шевченко', ts: '2026-12-24', bookId: '7' })
const quotes = async () => (await records.getQuotes()).map((q) => q.text)

beforeEach(async () => {
  await syncRecords()
  clearAll()
  Object.assign(server, { statuses: {}, notes: {}, tags: {}, ratings: {}, quotes: [], collections: [], nextId: 1 })
  isLoggedIn.value = true
  isOnline.value = true
})

describe('note, tags, rating', () => {
  it('reach the server, and an empty one deletes it there', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('ratings', '7', 5)
    await syncRecords()
    expect(server.notes).toEqual({ '7': 'Думка' })
    expect(server.ratings['7']!.rating).toBe(5)
    await records.saveBookRecord('notes', '7', '')
    await records.saveBookRecord('ratings', '7', 0)
    await syncRecords()
    expect([server.notes, server.ratings]).toEqual([{}, {}])
  })

  it('written offline, are sent when the connection returns; the rest comes from the server', async () => {
    server.notes = { '8': 'З іншого телефона' }
    isOnline.value = false
    await records.saveBookRecord('notes', '7', 'Нова')
    await syncRecords()
    expect(server.notes['7']).toBeUndefined()
    isOnline.value = true
    await syncRecords()
    expect(await records.getBookRecords('notes')).toEqual({ '7': 'Нова', '8': 'З іншого телефона' })
    expect(server.notes['7']).toBe('Нова')
  })

  it('deleted elsewhere, they go here too, but not those of a book kept on the device', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('notes', 'lb:1', 'Лише тут')
    await syncRecords()
    server.notes = {}
    await syncRecords()
    expect(await records.getBookRecords('notes')).toEqual({ 'lb:1': 'Лише тут' })
    expect(server.notes).toEqual({})
  })

  it('stay marked when the server refuses', async () => {
    api.setNote.mockRejectedValueOnce(new Error('500'))
    await records.saveBookRecord('notes', '7', 'Думка')
    await syncRecords(['tags'])
    expect(await records.getBookRecord('notes', '7')).toBe('Думка')
    await syncRecords()
    expect(server.notes).toEqual({ '7': 'Думка' })
  })

  it('a tag is renamed or taken off in every book at once', async () => {
    await records.saveBookRecord('tags', '7', ['дорога', 'класика'])
    await records.saveBookRecord('tags', 'lb:1', ['дорога'])
    await records.renameTag('дорога', 'класика')
    expect(await records.getBookRecords('tags')).toEqual({ '7': ['класика'], 'lb:1': ['класика'] })
    await records.renameTag('класика', '')
    await syncRecords()
    expect(await records.getBookRecords('tags')).toEqual({})
    expect(server.tags).toEqual({})
  })
})

describe('quotes', () => {
  it('are added once, changed and deleted on the server', async () => {
    await Promise.all([records.addQuote(quote('Рядок')), syncRecords(['quotes'])])
    await syncRecords()
    expect(server.quotes).toMatchObject([{ text: 'Рядок', book_id: 7 }])
    const [saved] = await records.getQuotes()
    await records.editQuote(saved!.id, 'Виправлено')
    await syncRecords()
    expect(server.quotes).toMatchObject([{ text: 'Виправлено' }])
    await records.removeQuote(saved!)
    await syncRecords()
    expect(server.quotes).toEqual([])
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
    expect([await quotes(), server.quotes]).toEqual([[], []])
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
    await records.editQuote((await records.getQuotes())[0]!.id, 'Чистовик')
    answer()
    await syncRecords()
    expect(await quotes()).toEqual(['Чистовик'])
    expect(server.quotes.map((q) => q.text)).toEqual(['Чистовик'])
  })

  it('saved by an earlier version, is matched with its row, not sent again', async () => {
    server.quotes = [{ id: 40, text: 'Рядок', book: 'Кобзар', author: '', ts: '2026-01-01', book_id: null }]
    await local.addQuote({ ...quote('Рядок'), bookId: undefined })
    await syncRecords()
    expect(server.quotes).toHaveLength(1)
    expect(await quotes()).toEqual(['Рядок'])
  })
})

describe('collections', () => {
  it('keep the books of this device next to those of the server', async () => {
    const col = await records.addCollection('Дорога', ['lb:1', '7'])
    await syncRecords()
    expect(server.collections).toMatchObject([{ name: 'Дорога', books: [7] }])
    server.collections[0]!.books = [8]
    await syncRecords()
    expect((await records.getCollections())[0]).toMatchObject({ id: col.id, books: ['lb:1', '8'] })
  })

  it('stand in the order set on another device; books of this one keep their places', async () => {
    await records.addCollection('Дорога', ['7', 'lb:1', '8'])
    await syncRecords()
    server.collections[0]!.books = [8, 7, 9]
    await syncRecords()
    expect((await records.getCollections())[0]!.books).toEqual(['8', 'lb:1', '7', '9'])
  })

  it('of an earlier version take the server id as their own', async () => {
    server.collections = [{ id: 3, name: 'Стара', books: [7], description: '', created_at: '', updated: null }]
    const old = { id: 3, name: 'Стара', books: [7] as never, description: '', created: '' }
    await local.saveCollection(old)
    await syncRecords()
    expect(await records.getCollections()).toMatchObject([{ id: 3, serverId: 3, books: ['7'] }])
    await records.removeCollection((await records.getCollections())[0]!)
    await syncRecords()
    expect(server.collections).toEqual([])
  })

  it('created once, though the answer to the creation was lost', async () => {
    api.createCollection.mockImplementationOnce(async (name: string, books: number[], description?: string) => {
      server.collections.push({ id: 50, name, books, description: description ?? '', created_at: '', updated: null })
      throw new TypeError('Failed to fetch')
    })
    await records.addCollection('Дорога', ['7'])
    await syncRecords()
    await syncRecords()
    expect(server.collections).toHaveLength(1)
    expect(await records.getCollections()).toMatchObject([{ serverId: 50, books: ['7'] }])
  })

  it('a guest keeps everything on the device', async () => {
    isLoggedIn.value = false
    api.createCollection.mockClear()
    await records.addCollection('Гостя')
    await syncRecords()
    expect(api.createCollection).not.toHaveBeenCalled()
    isLoggedIn.value = true
    await syncRecords()
    expect(server.collections).toMatchObject([{ name: 'Гостя' }])
  })
})

/** Another device of the same person: a change that is on the server by now */
const long = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString().replace('T', ' ').slice(0, 19)

describe('changed on two devices', () => {
  /** Both devices have the same, then this one is changed without a connection */
  async function apart(change: () => Promise<unknown>) {
    await syncRecords()
    isOnline.value = false
    await change()
    await syncRecords()
    isOnline.value = true
  }

  it('a note: both texts stay, on both sides', async () => {
    await records.saveBookRecord('notes', '7', 'Початок')
    await apart(() => records.saveBookRecord('notes', '7', 'Думка звідси'))
    server.notes['7'] = 'Думка з телефона'
    await syncRecords()
    await syncRecords()
    expect(server.notes['7']).toBe('Думка з телефона\n\nДумка звідси')
    expect(await records.getBookRecord('notes', '7')).toBe(server.notes['7'])
  })

  it('tags: additions and removals of both count', async () => {
    await records.saveBookRecord('tags', '7', ['дорога', 'класика'])
    await apart(() => records.saveBookRecord('tags', '7', ['дорога', 'вечір']))
    server.tags['7'] = ['дорога', 'класика', 'школа']
    await syncRecords()
    expect(server.tags['7']!.sort()).toEqual(['вечір', 'дорога', 'школа'])
  })

  it.each([
    ['newer there', 5, 5],
    ['newer here', -5, 2],
  ])('a rating: the later one, %s', async (_name, minutes, expected) => {
    await records.saveBookRecord('ratings', '7', 3)
    await apart(() => records.saveBookRecord('ratings', '7', 2))
    server.ratings['7'] = { rating: 5, updated: long(minutes) }
    await syncRecords()
    expect(server.ratings['7']!.rating).toBe(expected)
    expect(await records.getBookRecord('ratings', '7')).toBe(expected)
  })

  it('a status: the later one; taken off there, it does not come back', async () => {
    await records.saveBookRecord('statuses', '7', 'reading')
    await records.saveBookRecord('statuses', '8', 'reading')
    await apart(() => records.saveBookRecord('statuses', '7', 'paused'))
    server.statuses['7'] = { status: 'done', updated: long(5) }
    delete server.statuses['8']
    await syncRecords()
    expect(await records.getBookRecords('statuses')).toEqual({ '7': 'done' })
    expect(Object.keys(server.statuses)).toEqual(['7'])
  })

  it('a status is said to the server once', async () => {
    await records.saveBookRecord('statuses', '7', 'reading')
    await syncRecords()
    api.setBookStatus.mockClear()
    await syncRecords()
    expect(api.setBookStatus).not.toHaveBeenCalled()
  })

  it('a quote: it becomes two', async () => {
    await records.addQuote(quote('Рядок'))
    await apart(async () => records.editQuote((await records.getQuotes())[0]!.id, 'Рядок звідси'))
    server.quotes[0]!.text = 'Рядок з телефона'
    await syncRecords()
    await syncRecords()
    expect(server.quotes.map((q) => q.text).sort()).toEqual(['Рядок з телефона', 'Рядок звідси'])
    expect((await quotes()).sort()).toEqual(['Рядок з телефона', 'Рядок звідси'])
  })

  it('a collection: the later name, the books of both', async () => {
    const col = await records.addCollection('Дорога', ['1', '2', 'lb:1'])
    await apart(() => records.editCollection(col.id, { name: 'Звідси', books: ['1', 'lb:1', '3'] }))
    Object.assign(server.collections[0]!, { name: 'З телефона', books: [1, 2, 4], updated: long(5) })
    await syncRecords()
    expect(server.collections).toMatchObject([{ name: 'З телефона', books: [1, 3, 4] }])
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
      const [first, second] = (await records.getQuotes()).sort((a, b) => a.id - b.id)
      await records.editQuote(first!.id, 'Перша, змінена тут')
      await records.removeQuote(second!)
    })
    server.notes = { '8': 'Змінено там' }
    server.quotes.shift()
    server.quotes[0]!.text = 'Друга, змінена там'
    await syncRecords()
    expect(server.notes).toEqual({ '7': 'Змінено тут', '8': 'Змінено там' })
    expect((await quotes()).sort()).toEqual(['Друга, змінена там', 'Перша, змінена тут'])
    expect(server.quotes.map((q) => q.text).sort()).toEqual(['Друга, змінена там', 'Перша, змінена тут'])
  })
})

it("a guest signs in: the account's records stay, the guest's come next to them", async () => {
  server.notes = { '7': 'Заметка акаунта' }
  server.ratings = { '7': { rating: 5, updated: long(-60) } }
  server.statuses = { '7': { status: 'done', updated: long(-60) } }
  server.tags = { '7': ['класика'] }
  server.collections = [{ id: 3, name: 'Полиця', books: [1], description: '', created_at: '', updated: null }]
  isLoggedIn.value = false
  await records.saveBookRecord('notes', '7', 'Заметка гостя')
  await records.saveBookRecord('ratings', '7', 1)
  await records.saveBookRecord('statuses', '7', 'want_to_read')
  await records.saveBookRecord('tags', '7', ['дорога'])
  await records.addCollection('Полиця', ['7'])
  isLoggedIn.value = true
  await syncRecords()
  expect(server.notes['7']).toBe('Заметка акаунта\n\nЗаметка гостя')
  expect([server.ratings['7']!.rating, server.statuses['7']!.status]).toEqual([5, 'done'])
  expect(server.tags['7']!.sort()).toEqual(['дорога', 'класика'])
  expect(server.collections).toMatchObject([{ name: 'Полиця', books: [7, 1] }])
  expect(await records.getBookRecords('notes')).toEqual({ '7': server.notes['7'] })
})
