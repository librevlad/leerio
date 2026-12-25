import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { useLocalData } from '../../composables/useLocalData'
import { useRecords } from '../../composables/useRecords'
import i18n from '../../i18n'
import { clearAll, storage } from '../../test/idbMemory'
import type { Book } from '../../types'
import BookRecords from './BookRecords.vue'

vi.mock('idb-keyval', () => import('../../test/idbMemory'))
vi.mock('../../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false) }) }))
vi.mock('../../api', () => ({ api: {} }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../../composables/useToast', () => ({ useToast: () => toast }))

const book = { id: 'lb:1', title: 'Кобзар', author: 'Шевченко' } as Book
const local = useLocalData()
const records = useRecords()
let w: VueWrapper

async function open(shown = book) {
  w?.unmount()
  w = mount(BookRecords, { props: { book: shown }, global: { plugins: [i18n], stubs: { teleport: true } } })
  await flushPromises()
}
const tile = (name: string) => w.get(`[data-testid="open-${name}"]`)
const button = (label: string) =>
  w.findAll('button').find((b) => b.text() === label || b.attributes('aria-label') === label)!
async function press(target: { trigger: (e: string) => Promise<void> }, event = 'click') {
  await target.trigger(event)
  await flushPromises()
}
async function undo() {
  toast.success.mock.lastCall![1].run()
  await flushPromises()
}

beforeEach(async () => {
  clearAll()
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
  await open()
})

describe('what a listener keeps about a book', () => {
  it('a rating is set, changed and taken away by the same star', async () => {
    await press(button('Оценка: 4 из 5'))
    expect(await local.getRecord('ratings', 'lb:1')).toBe(4)
    await press(button('Оценка: 4 из 5'))
    expect(await local.getRecord('ratings', 'lb:1')).toBeUndefined()
  })

  it('a note: written, kept when the sheet is closed by a tap outside, deleted and brought back', async () => {
    await press(tile('note'))
    await w.get('textarea').setValue('Дума')
    await press(w.get('.bg-black\\/50'))
    expect(tile('note').text()).toContain('Дума')

    await press(tile('note'))
    await press(button('Удалить'))
    expect(await local.getRecord('notes', 'lb:1')).toBeUndefined()
    await undo()
    expect(tile('note').text()).toContain('Дума')
  })

  it('a note is saved while it is being typed; what another device adds meanwhile stays', async () => {
    const saved = () => local.getRecord('notes', 'lb:1')
    vi.useFakeTimers()
    try {
      await press(tile('note'))
      await w.get('textarea').setValue('Перша')
      await vi.advanceTimersByTimeAsync(800)
      expect(await saved()).toBe('Перша')

      // The window is closed or another one signs out: there is no pause to wait for
      await w.get('textarea').setValue('Перша думка')
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(await saved()).toBe('Перша думка')

      await records.saveBookRecord('notes', 'lb:1', 'З телефона\n\nПерша думка')
      await vi.advanceTimersByTimeAsync(0)
      const field = w.get('textarea').element as HTMLTextAreaElement
      expect(field.value).toBe('З телефона\n\nПерша думка')

      // Emptied to begin anew, it is not deleted yet
      await w.get('textarea').setValue('')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await saved()).toBe('З телефона\n\nПерша думка')
      expect(toast.success).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('quotes: added, corrected, deleted and brought back; other books keep theirs', async () => {
    await records.addQuote({ text: 'Чужа', book: 'Кобзар', author: 'Шевченко', ts: '', bookId: 'lb:2' })
    await press(tile('quotes'))
    await w.get('textarea').setValue(' Реве та стогне ')
    await press(w.get('form'), 'submit')
    expect(w.findAll('[data-testid="quote"]').map((q) => q.text())).toEqual(['Реве та стогне'])

    await press(button('Изменить'))
    await w.get('textarea').setValue('Реве та стогне Дніпр')
    await press(w.get('[data-testid="quote"] form'), 'submit')
    expect(w.get('[data-testid="quote"]').text()).toBe('Реве та стогне Дніпр')

    await press(button('Изменить'))
    await press(button('Удалить'))
    expect(w.findAll('[data-testid="quote"]')).toHaveLength(0)
    await undo()
    expect(w.findAll('[data-testid="quote"]')).toHaveLength(1)
    expect(await records.getQuotes()).toHaveLength(2)
  })

  it('tags: a new one, one of another book, a rename and a removal in every book, with a way back', async () => {
    await records.saveBookRecord('tags', '7', ['дорога'])
    await flushPromises()
    await press(tile('tags'))
    await w.get('input').setValue('класика')
    await press(w.get('form'), 'submit')
    await press(w.findAll('[role="checkbox"]').find((c) => c.text() === 'дорога')!)
    expect(tile('tags').text()).toContain('класика, дорога')

    await press(button('Изменить: дорога'))
    await w.get('li input').setValue('в дорозі')
    await press(w.get('li form'), 'submit')
    expect(await records.getBookRecords('tags')).toEqual({ '7': ['в дорозі'], 'lb:1': ['класика', 'в дорозі'] })

    await press(button('Изменить: в дорозі'))
    await press(button('Удалить'))
    expect(await records.getBookRecords('tags')).toEqual({ 'lb:1': ['класика'] })
    await undo()
    expect(await records.getBookRecords('tags')).toEqual({ '7': ['в дорозі'], 'lb:1': ['класика', 'в дорозі'] })
  })

  it('collections: a new one takes the book, a tap takes it out', async () => {
    await press(tile('collections'))
    await w.get('input').setValue('На зиму')
    await press(w.get('form'), 'submit')
    expect(tile('collections').text()).toContain('На зиму')
    await press(w.get('[role="checkbox"]'))
    expect(await records.getCollections()).toMatchObject([{ name: 'На зиму', books: [] }])
  })

  it('a refused save is said, and nothing pretends to be saved', async () => {
    vi.spyOn(records, 'getBookRecord')
    localStorage.setItem('leerio_data_switch', 'someone')
    const { startSession } = await import('../../utils/sessionAccount')
    localStorage.removeItem('leerio_data_switch')
    startSession('')
    localStorage.setItem('leerio_data_switch', 'someone')
    await press(button('Оценка: 5 из 5'))
    expect(toast.error).toHaveBeenCalledWith('Не удалось сохранить')
    localStorage.removeItem('leerio_data_switch')
    expect(await local.getRecord('ratings', 'lb:1')).toBeUndefined()
  })

  it('what was typed stays in the field when it cannot be saved', async () => {
    const full = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
    storage.beforeWrite = full
    await press(tile('quotes'))
    await w.get('textarea').setValue('Реве та стогне')
    await press(w.get('form'), 'submit')
    expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('Реве та стогне')
    await press(w.get('.bg-black\\/50'))

    await press(tile('note'))
    await w.get('textarea').setValue('Дума')
    await press(button('Готово'))
    expect(toast.error).toHaveBeenCalledTimes(2)
    storage.beforeWrite = undefined
    await press(tile('note'))
    expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('Дума')
    await press(button('Готово'))
    expect(await local.getRecord('notes', 'lb:1')).toBe('Дума')
  })

  it('a changed quote stays in its field when it cannot be saved', async () => {
    await records.addQuote({ text: 'Реве', book: 'Кобзар', author: 'Шевченко', ts: '', bookId: 'lb:1' })
    await flushPromises()
    await press(tile('quotes'))
    await press(button('Изменить'))
    await w.get('textarea').setValue('Реве та стогне')
    storage.beforeWrite = () => Promise.reject(new Error('full'))
    await press(w.get('[data-testid="quote"] form'), 'submit')
    storage.beforeWrite = undefined
    expect((w.get('textarea').element as HTMLTextAreaElement).value).toBe('Реве та стогне')
  })

  it('the last tick of a tag taken off can be brought back; the others are no event', async () => {
    await records.saveBookRecord('tags', '7', ['зима'])
    await records.saveBookRecord('tags', 'lb:1', ['дорога', 'зима'])
    await flushPromises()
    await press(tile('tags'))
    const tag = (name: string) => w.findAll('[role="checkbox"]').find((c) => c.text() === name)!
    await press(tag('зима'))
    expect(toast.success).not.toHaveBeenCalled()
    await press(tag('дорога'))
    expect(tag('дорога')).toBeUndefined()
    await undo()
    expect(await local.getRecord('tags', 'lb:1')).toEqual(['дорога'])
  })
})
