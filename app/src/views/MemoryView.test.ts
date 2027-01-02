import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { useBooks } from '../composables/useBooks'
import { useFileScanner } from '../composables/useFileScanner'
import { useLocalBooks } from '../composables/useLocalBooks'
import { useLocalData } from '../composables/useLocalData'
import { recordsChanged } from '../composables/useRecords'
import { useToast } from '../composables/useToast'
import { clearAll, storage } from '../test/idbMemory'
import type { Book, FsBookMeta } from '../types'
import MemoryView from './MemoryView.vue'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false) }) }))
const loadBook = vi.hoisted(() => vi.fn())
const readChapters = vi.hoisted(() => vi.fn())
vi.mock('../composables/usePlayer', () => ({
  readChapters,
  usePlayer: () => ({ loadBook, formatTime: (seconds: number) => String(seconds) }),
}))
const chapter = (filename: string, index = 0) => ({ index, filename, path: '', duration: 60 })
const api = vi.hoisted(() => ({ getBooks: vi.fn() }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))

const kobzar = { id: '7', title: 'Кобзар', author: 'Тарас Шевченко', mp3_count: 5 } as Book
const local = useLocalData()

async function open() {
  const w = mount(MemoryView, { global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  await flushPromises()
  return w
}

beforeEach(async () => {
  clearAll()
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
  useBooks().books.value = []
  api.getBooks.mockReset().mockRejectedValue(new TypeError('Failed to fetch'))
  await local.addBookmark('7', { track: 2, time: 40, note: 'Думка', ts: '2026-12-24' })
})

describe('Memory', () => {
  it('names a book that was opened, and plays it from the mark, without the server', async () => {
    await local.rememberBook(kobzar)
    const w = await open()
    expect(w.text()).toContain('Кобзар')
    expect(w.text()).not.toContain('Неизвестная книга')
    expect(api.getBooks).not.toHaveBeenCalled()
    await w.find('button.btn-primary').trigger('click')
    expect(loadBook).toHaveBeenCalledWith(expect.objectContaining({ id: '7' }), 2, true, 40)
  })

  it('names the chapter: of a server book once its list is known, of a device book always', async () => {
    const line = async () => (await open()).findAll('article').map((a) => a.findAll('p').slice(-2)[0]!.text())
    expect(await line()).toEqual(['Глава 3 · 40'])
    await local.setTrackMeta('7', ['1.mp3', '2.mp3', 'Дорога.mp3'].map(chapter))
    expect(await line()).toEqual(['Дорога · 40'])

    clearAll()
    const { localBooks } = useLocalBooks()
    localBooks.value = [{ id: 'lb:1', title: 'Своя', author: '', tracks: [chapter('10.mp3')], addedAt: '' }]
    localStorage.setItem('leerio_local_books', JSON.stringify(localBooks.value))
    await local.addBookmark('lb:1', { track: 0, time: 5, note: 'x', ts: '' })
    expect(await line()).toEqual(['Глава 10 · 5'])
    localBooks.value = []
    localStorage.clear()
  })

  it('a bookmark of a folder opens its own file here, and says when it is missing', async () => {
    clearAll()
    const { fsBooks } = useFileScanner()
    const tracks = ['01 Вступ.mp3', '02 Дорога.mp3'].map(chapter)
    fsBooks.value = { 'fs:1': { id: 'fs:1', title: 'Кобзар', author: '', tracks } as unknown as FsBookMeta }
    await local.addBookmark('fs:1', { track: 0, filename: '02 Дорога.mp3', time: 5, note: '', ts: '2026-12-25' })
    await local.addBookmark('fs:1', { track: 1, filename: '03 Дім.mp3', time: 6, note: '', ts: '2026-12-24' })
    const w = await open()
    const [here, missing] = w.findAll('article')
    expect(here!.text()).toContain('02 Дорога · 5')
    expect(missing!.text()).toContain('«03 Дім» здесь нет · 6')
    expect(missing!.find('button.btn-primary').exists()).toBe(false)
    await here!.find('button.btn-primary').trigger('click')
    expect(loadBook).toHaveBeenCalledWith(expect.objectContaining({ id: 'fs:1' }), 1, true, 5)
    fsBooks.value = {}
  })

  it('an uploaded book not opened here yet: its chapters are asked for before one plays', async () => {
    clearAll()
    const id = 'ub:me:kobzar'
    await local.rememberBook({ ...kobzar, id })
    await local.addBookmark(id, { track: 0, filename: 'Дорога.mp3', time: 5, note: '', ts: '' })
    readChapters.mockImplementation(() => local.setTrackMeta(id, ['Вступ.mp3', 'Дорога.mp3'].map(chapter)))
    const w = await open()
    expect(w.text()).toContain('Дорога · 5')
    await w.find('button.btn-primary').trigger('click')
    await flushPromises()
    expect(loadBook).toHaveBeenCalledWith(expect.objectContaining({ id }), 1, true, 5)
  })

  it('names a book seen only in the catalog', async () => {
    api.getBooks.mockReset().mockResolvedValue([kobzar])
    await useBooks().load()
    useBooks().books.value = []
    expect((await open()).text()).toContain('Кобзар')
    expect(api.getBooks).toHaveBeenCalledTimes(1)
  })

  it('asks for the catalog when a synced mark is of a book never seen here', async () => {
    api.getBooks.mockReset().mockResolvedValue([kobzar])
    const w = await open()
    expect(w.text()).toContain('Кобзар')
    expect(w.text()).toContain('Слушать с этого места')
  })

  it('stays usable when the title cannot be found out', async () => {
    const w = await open()
    expect(w.text()).toContain('Думка')
    expect(w.text()).toContain('Неизвестная книга')
  })

  it.each([
    ['Закладка', async () => (await local.getBookmarks('7')).map((b) => b.note)],
    ['Заметка', async () => Object.values(await local.getRecords('notes'))],
    ['Цитата', async () => (await local.getQuotes()).map((q) => q.text)],
  ])('%s: corrected, deleted and brought back', async (kind, stored) => {
    await local.setRecord('notes', '7', 'Думка')
    await local.addQuote({ text: 'Думка', book: 'Кобзар', author: '', ts: '', bookId: '7' })
    const w = await open()
    const card = () => w.findAll('article').find((a) => a.text().startsWith(kind))!
    const edit = () => card().get('button[aria-label="Изменить"]').trigger('click')
    await edit()
    await card().get('textarea').setValue('Нова думка')
    await card().get('form').trigger('submit')
    await flushPromises()
    expect(await stored()).toEqual(['Нова думка'])
    expect(card().text()).toContain('Нова думка')

    await edit()
    await card()
      .findAll('button')
      .find((b) => b.text() === 'Удалить')!
      .trigger('click')
    await flushPromises()
    expect(await stored()).toEqual([])
    const { toasts } = useToast()
    toasts.value[toasts.value.length - 1]!.action!.run()
    await flushPromises()
    expect(await stored()).toEqual(['Нова думка'])
  })

  it('the label of a bookmark can be erased, the bookmark stays', async () => {
    const w = await open()
    await w.get('button[aria-label="Изменить"]').trigger('click')
    await w.get('textarea').setValue(' ')
    expect(w.get('button[type="submit"]').attributes('disabled')).toBeUndefined()
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.find('form').exists()).toBe(false)
    expect((await local.getBookmarks('7')).map(({ time, note }) => [time, note])).toEqual([[40, '']])
    expect(w.findAll('article')).toHaveLength(1)
    expect(w.text()).not.toContain('Думка')
  })

  it.each([
    ['Закладка', async (note: string) => local.saveMark({ ...(await local.getBookmarks('7'))[0]!, bookId: '7', note })],
    ['Заметка', async (text: string) => local.setRecord('notes', '7', text)],
    ['Цитата', async (text: string) => local.saveQuote({ ...(await local.getQuotes())[0]!, text })],
  ])('%s: what came from another device while the field was open stays too', async (kind, sync) => {
    await local.setRecord('notes', '7', 'Думка')
    await local.addQuote({ text: 'Думка', book: 'Кобзар', author: '', ts: '', bookId: '7' })
    const w = await open()
    const card = () => w.findAll('article').find((a) => a.text().startsWith(kind))!
    await card().get('button[aria-label="Изменить"]').trigger('click')
    await card().get('textarea').setValue('Думка\nзвідси')
    await sync('Думка\nз телефона')
    recordsChanged()
    await flushPromises()
    expect((card().get('textarea').element as HTMLTextAreaElement).value).toBe('Думка\nзвідси')
    await card().get('form').trigger('submit')
    await flushPromises()
    expect(card().text()).toContain('Думка\nз телефона\nзвідси')
  })

  it('a field stays open when another device deletes the entry, and its text is saved', async () => {
    const w = await open()
    await w.get('button[aria-label="Изменить"]').trigger('click')
    await w.get('textarea').setValue('Думка і далі')
    await local.dropMark({ ...(await local.getBookmarks('7'))[0]!, bookId: '7' })
    recordsChanged()
    await flushPromises()
    await w.get('form').trigger('submit')
    await flushPromises()
    expect((await local.getBookmarks('7')).map((b) => b.note)).toEqual(['Думка і далі'])
  })

  it('a change that cannot be saved stays in its field', async () => {
    const w = await open()
    await w.get('button[aria-label="Изменить"]').trigger('click')
    await w.get('textarea').setValue('Нова думка')
    storage.beforeWrite = () => Promise.reject(new Error('full'))
    await w.get('form').trigger('submit')
    await flushPromises()
    storage.beforeWrite = undefined
    expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('Нова думка')
  })
})
