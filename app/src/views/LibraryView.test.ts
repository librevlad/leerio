import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { useBooks } from '../composables/useBooks'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'
import { ApiError } from '../utils/apiError'
import LibraryView from './LibraryView.vue'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false) }) }))
const router = vi.hoisted(() => ({ replace: vi.fn() }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => router }))
const api = vi.hoisted(() => ({ getBooks: vi.fn() }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))

const books = [
  { id: '1', title: 'Кобзар', author: 'Тарас Шевченко', reader: 'Богдан Ступка', category: 'Поезія', folder: 'a' },
  { id: '2', title: 'Маруся Чурай', author: 'Ліна Костенко', reader: 'Ада Роговцева', category: 'Поезія', folder: 'b' },
  { id: '3', title: 'Тигролови', author: 'Іван Багряний', category: 'Проза', folder: 'c' },
] as Book[]

async function open() {
  const w = mount(LibraryView, {
    global: {
      plugins: [i18n],
      stubs: { BookCard: { props: ['book'], template: '<i class="book">{{ book.title }}</i>' }, AddBookFab: true },
    },
  })
  await flushPromises()
  return w
}
const shown = (w: Awaited<ReturnType<typeof open>>) => w.findAll('.book').map((book) => book.text())
const press = async (w: Awaited<ReturnType<typeof open>>, label: string) => {
  await w
    .findAll('button')
    .find((b) => b.text().startsWith(label))!
    .trigger('click')
  await flushPromises()
}

beforeEach(() => {
  clearAll()
  vi.clearAllMocks()
  window.scrollTo = vi.fn()
  i18n.global.locale.value = 'ru'
  useBooks().books.value = []
  api.getBooks.mockReset().mockResolvedValue(books)
})

describe('the catalog', () => {
  it('a server failure is an error with a retry, not "no books found"', async () => {
    api.getBooks.mockReset().mockRejectedValueOnce(new ApiError(500, 'Internal server error')).mockResolvedValue(books)
    const w = await open()
    expect(w.text()).toContain('Сервер Leerio не отвечает')
    expect(w.text()).not.toContain('Книги не найдены')
    await press(w, 'Повторить')
    expect(shown(w)).toHaveLength(3)
  })

  it('an empty catalog is still just empty', async () => {
    api.getBooks.mockResolvedValue([])
    expect((await open()).text()).toContain('Книги не найдены')
  })

  it('spaces search for nothing, a reader is found by name', async () => {
    const w = await open()
    const search = w.find('input[type="search"]')
    await search.setValue('   ')
    expect(shown(w)).toHaveLength(3)
    expect(router.replace).not.toHaveBeenCalled()
    await search.setValue(' роговцева ')
    expect(shown(w)).toEqual(['Маруся Чурай'])
    expect(router.replace).toHaveBeenLastCalledWith({ query: { q: 'роговцева' } })
  })

  it('a category is chosen without the server, and the other categories stay in reach', async () => {
    const w = await open()
    await press(w, 'Проза')
    expect(shown(w)).toEqual(['Тигролови'])
    await press(w, 'Поезія')
    expect(shown(w)).toEqual(['Кобзар', 'Маруся Чурай'])
    expect(api.getBooks).toHaveBeenCalledTimes(1)
  })
})
