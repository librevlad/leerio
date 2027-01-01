import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { useBooks } from '../composables/useBooks'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'
import { ApiError } from '../utils/apiError'
import BookActions from '../components/book/BookActions.vue'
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

  it('Back closes the list of statuses', async () => {
    const w = await open()
    await press(w, 'Статус')
    expect(w.text()).toContain('Не интересно')
    history.back()
    await vi.waitFor(() => expect(w.text()).not.toContain('Не интересно'))
  })

  it('announces current filter choices and expansion to assistive technology', async () => {
    const w = await open()
    expect(w.get('input[type="search"]').attributes('aria-label')).toBe('Поиск...')
    expect(w.get('button[aria-pressed="true"]').text()).toBe('Все')
    await press(w, 'Проза')
    expect(w.get('button[aria-pressed="true"]').text()).toContain('Проза')
    const status = w.get('button[aria-controls="catalog-status-options"]')
    expect(status.attributes('aria-expanded')).toBe('false')
    await status.trigger('click')
    expect(status.attributes('aria-expanded')).toBe('true')
    const options = w.get('#catalog-status-options').findAll('button')
    expect(options[0]!.attributes('aria-pressed')).toBe('true')
    await options[1]!.trigger('click')
    expect(status.attributes('aria-expanded')).toBe('false')
    await status.trigger('click')
    expect(w.get('#catalog-status-options').findAll('button')[1]!.attributes('aria-pressed')).toBe('true')
    w.unmount()
  })

  it('names the statuses as the page of a book does', async () => {
    const page = mount(BookActions, { props: { bookId: '1' }, global: { plugins: [i18n], directives: { ripple: {} } } })
    const names = page.findAll('button').map((b) => b.text())
    const w = await open()
    await press(w, 'Статус')
    const filters = w.findAll('.whitespace-nowrap').map((b) => b.text())
    expect(filters.sort()).toEqual(['Все', ...names].sort())
  })

  it('the section of own books is named in the language of the app', async () => {
    api.getBooks.mockResolvedValue([...books, { ...books[0], id: 'ub:me:a', title: 'Своя', category: 'My Books' }])
    const w = await open()
    await press(w, 'Мои книги')
    expect(shown(w)).toEqual(['Своя'])
    expect(w.text()).not.toContain('My Books')
  })

  it('Back to the catalog finds as many books as were shown before', async () => {
    api.getBooks.mockResolvedValue(Array.from({ length: 200 }, (_, i) => ({ ...books[0], id: String(i) })))
    history.replaceState({ shown: 120 }, '')
    const w = await open()
    expect(shown(w)).toHaveLength(120)
    history.replaceState(null, '')
  })

  it('a refresh keeps the list on the screen, and the return of the connection is one', async () => {
    const w = await open()
    let answer = (_: Book[]) => {}
    api.getBooks.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(shown(w)).toHaveLength(3)
    answer(books.slice(0, 1))
    await flushPromises()
    expect(shown(w)).toEqual(['Кобзар'])
  })

  it('on the web without a connection the bar over the page says it, the page only offers to repeat', async () => {
    api.getBooks.mockReset().mockRejectedValue(new TypeError('Failed to fetch'))
    window.dispatchEvent(new Event('offline'))
    const w = await open()
    expect(w.text()).toContain('Повторить')
    expect(w.text()).not.toContain('Нет связи')
    window.dispatchEvent(new Event('online'))
    await flushPromises()
  })
})
