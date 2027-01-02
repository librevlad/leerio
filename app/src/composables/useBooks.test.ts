import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false) }) }))
const api = vi.hoisted(() => ({ getBooks: vi.fn() }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))

import { useBooks } from './useBooks'
import { useBookStatus } from './useBookStatus'
import { useLocalData } from './useLocalData'

const make = (id: string, category = '') => ({ id, category, title: `Book ${id}`, author: '' }) as Book
const down = new TypeError('Failed to fetch')

beforeEach(() => {
  clearAll()
  api.getBooks.mockReset()
  const b = useBooks()
  b.books.value = []
  b.error.value = null
})

describe('useBooks', () => {
  it('categories are unique and sorted', () => {
    const b = useBooks()
    expect(b.categories.value).toEqual([])
    b.books.value = [make('1', 'Языки'), make('2', 'Другое'), make('3', 'Бизнес'), make('4', 'Языки')]
    expect(b.categories.value).toEqual(['Бизнес', 'Языки', 'Другое'])
  })

  it('loads the catalog and keeps it on the device', async () => {
    api.getBooks.mockResolvedValue([make('1')])
    const b = useBooks()
    await b.load()
    expect(b.books.value).toMatchObject([{ id: '1' }])
    expect(b.loading.value).toBe(false)
    expect(await useLocalData().getBooks()).toMatchObject([{ id: '1', title: 'Book 1' }])
  })

  it('orders the parts of a series by number', async () => {
    api.getBooks.mockResolvedValue(['1', '10', '11', '2'].map((id) => make(id)))
    const b = useBooks()
    await b.load()
    expect(b.books.value.map((x) => x.id)).toEqual(['1', '2', '10', '11'])
  })

  it('shows a guest the statuses kept on the device', async () => {
    await useLocalData().setRecord('statuses', '2', 'reading')
    api.getBooks.mockResolvedValue([make('1'), make('2')])
    const b = useBooks()
    await b.load()
    expect(b.books.value.map((x) => x.book_status)).toEqual([undefined, 'reading'])
  })

  it('a mark taken off leaves the list at once, without the server as well', async () => {
    const { saveStatus } = useBookStatus()
    await saveStatus('1', 'done')
    api.getBooks.mockResolvedValue([make('1')])
    const b = useBooks()
    await b.load()
    api.getBooks.mockRejectedValue(down)
    await saveStatus('1', undefined)
    await b.load()
    await vi.waitFor(() => expect(b.books.value[0]!.book_status).toBeUndefined())
    await saveStatus('1', 'reading')
    await vi.waitFor(() => expect(b.books.value[0]!.book_status).toBe('reading'))
  })

  it('two loads at once ask the server once', async () => {
    api.getBooks.mockResolvedValue([make('1')])
    const b = useBooks()
    await Promise.all([b.load(), b.load()])
    expect(api.getBooks).toHaveBeenCalledTimes(1)
  })

  it('a failed refresh leaves the list on the screen', async () => {
    const b = useBooks()
    b.books.value = [make('1')]
    api.getBooks.mockRejectedValue(down)
    await b.load()
    expect(b.books.value).toMatchObject([{ id: '1' }])
    expect(b.error.value).toBeNull()
  })

  it('without the server the kept catalog is shown', async () => {
    await useLocalData().setBooks([make('1')], null)
    api.getBooks.mockRejectedValue(down)
    const b = useBooks()
    await b.load()
    expect(b.books.value).toMatchObject([{ id: '1' }])
    expect(b.error.value).toBeNull()
  })

  it('with nothing to show it tells the reason until a load succeeds', async () => {
    api.getBooks.mockRejectedValueOnce(down)
    const b = useBooks()
    await b.load()
    expect(b.error.value).toBe(down)
    api.getBooks.mockResolvedValueOnce([])
    await b.load()
    expect(b.error.value).toBeNull()
  })
})
