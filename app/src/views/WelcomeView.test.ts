import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import i18n from '../i18n'
import WelcomeView from './WelcomeView.vue'

const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
const env = vi.hoisted(() => ({ native: false }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native },
  registerPlugin: () => ({}),
}))
vi.mock('../composables/useTelemetry', () => ({ useTracking: () => ({ track: vi.fn() }) }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const addLocalBook = vi.hoisted(() => vi.fn())
vi.mock('../composables/useLocalBooks', async (original) => ({
  ...(await original<typeof import('../composables/useLocalBooks')>()),
  useLocalBooks: () => ({ addLocalBook }),
}))

const loadBook = vi.hoisted(() => vi.fn())
vi.mock('../composables/usePlayer', () => ({ usePlayer: () => ({ loadBook }) }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
  env.native = false
})

function open() {
  const w = mount(WelcomeView, { global: { plugins: [i18n], stubs: { transition: true }, directives: { ripple: {} } } })
  const press = (text: string) =>
    w
      .findAll('button')
      .find((b) => b.text().includes(text))!
      .trigger('click')
  return { w, press }
}

async function toLastStep(...names: string[]) {
  const { w, press } = open()
  await press('Продолжить')
  const input = w.get('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: names.map((name) => new File(['x'], name)) })
  await input.trigger('change')
  await press('Продолжить')
  return { w, press }
}

it('the first book gets its files in reading order, plays, and opens in My Library', async () => {
  addLocalBook.mockResolvedValueOnce({ id: 'lb:1', title: 'Чехов', author: '', tracks: [{}, {}], addedAt: '' })
  const { press } = await toLastStep('Чехов - 10.mp3', 'Чехов - 2.mp3')
  await press('Начать слушать')
  await flushPromises()
  expect(addLocalBook.mock.calls[0]![0].map((f: File) => f.name)).toEqual(['Чехов - 2.mp3', 'Чехов - 10.mp3'])
  expect(loadBook.mock.calls[0]![0]).toMatchObject({ id: 'lb:1', mp3_count: 2 })
  expect(push).toHaveBeenCalledWith('/my-library')
})

it('a book that could not be added is not "done": the reason is said, the files stay', async () => {
  addLocalBook.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'))
  const { w, press } = await toLastStep('1.mp3')
  await press('Начать слушать')
  await flushPromises()
  expect(toast.error).toHaveBeenCalledWith('Не хватает места. Удалите книги и попробуйте снова')
  expect(push).not.toHaveBeenCalled()
  expect(w.text()).toContain('Файлов: 1')
})

it('the first step: one way on and one way out, and they look different', async () => {
  const { w, press } = open()
  const [on, out, ...more] = w.findAll('button')
  expect([on!.text(), out!.text(), more.length]).toEqual(['Продолжить', 'Пропустить', 0])
  expect(on!.classes()).toContain('btn-primary')
  expect(out!.classes()).not.toContain('btn')
  await press('Пропустить')
  expect(push).toHaveBeenCalledWith('/my-library')
})

it('the app: every way to add books is on the first step, nothing leads to the same list again', () => {
  env.native = true
  const { w } = open()
  expect(w.get('h1').text()).toBe('Добавьте свои книги')
  expect(w.findAll('button').map((b) => b.text())).toEqual([
    'Сканировать устройство',
    'Выбрать файлы',
    'Озвучить электронную книгу',
    'Пропустить',
  ])
})

it('nothing was picked: nothing is called ready, the catalog opens', async () => {
  const { w, press } = open()
  await press('Продолжить')
  await press('Пропустить')
  await flushPromises()
  expect(w.text()).not.toContain('готова')
  expect(addLocalBook).not.toHaveBeenCalled()
  expect(push).toHaveBeenCalledWith('/library')
})

it('the last step names the book; the system "Back" returns to the picked files', async () => {
  const { w } = await toLastStep('Чехов - Рассказы.mp3')
  expect(w.get('h1').text()).toBe('Рассказы')
  history.back()
  await vi.waitFor(() => expect(w.find('h1').text()).toBe('Добавьте свои книги'))
  expect(w.text()).toContain('Чехов - Рассказы.mp3')
})
