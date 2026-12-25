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
  notes: {} as Record<string, string>,
  tags: {} as Record<string, string[]>,
  ratings: {} as Record<string, number>,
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
  return {
    getAllNotesMap: vi.fn(async () => ({ ...server.notes })),
    setNote: vi.fn(async (id: string, text: string) => void (server.notes[id] = text)),
    deleteNote: vi.fn(async (id: string) => void delete server.notes[id]),
    getAllTagsMap: vi.fn(async () => structuredClone(server.tags)),
    setTags: vi.fn(async (id: string, tags: string[]) => {
      if (tags.length) server.tags[id] = tags
      else delete server.tags[id]
    }),
    getAllRatingsMap: vi.fn(async () => ({ ...server.ratings })),
    setRating: vi.fn(async (id: string, rating: number) => {
      if (rating) server.ratings[id] = rating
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
      const row = { id: server.nextId++, name, books, description, created_at: '2026-12-24' }
      server.collections.push(row)
      return row
    }),
    updateCollection: vi.fn(async (id: number, name: string, books: number[], description: string) => {
      Object.assign(withId(server.collections, id), { name, books, description })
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
  Object.assign(server, { notes: {}, tags: {}, ratings: {}, quotes: [], collections: [], nextId: 1 })
  isLoggedIn.value = true
  isOnline.value = true
})

describe('note, tags, rating', () => {
  it('reach the server, and an empty one deletes it there', async () => {
    await records.saveBookRecord('notes', '7', 'Думка')
    await records.saveBookRecord('ratings', '7', 5)
    await syncRecords()
    expect([server.notes, server.ratings]).toEqual([{ '7': 'Думка' }, { '7': 5 }])
    await records.saveBookRecord('notes', '7', '')
    await records.saveBookRecord('ratings', '7', 0)
    await syncRecords()
    expect([server.notes, server.ratings]).toEqual([{}, {}])
  })

  it('written offline, they win over the older ones of the server', async () => {
    server.notes = { '7': 'Стара', '8': 'З іншого телефона' }
    isOnline.value = false
    await records.saveBookRecord('notes', '7', 'Нова')
    await syncRecords()
    expect(api.setNote).not.toHaveBeenCalledWith('7', 'Нова')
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
    server.collections = [{ id: 3, name: 'Стара', books: [7], description: '', created_at: '' }]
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
      server.collections.push({ id: 50, name, books, description: description ?? '', created_at: '' })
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
