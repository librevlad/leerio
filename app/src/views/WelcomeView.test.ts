import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import i18n from '../i18n'
import WelcomeView from './WelcomeView.vue'

const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }))
vi.mock('../composables/useTelemetry', () => ({ useTracking: () => ({ track: vi.fn() }) }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const addLocalBook = vi.hoisted(() => vi.fn())
vi.mock('../composables/useLocalBooks', async (original) => ({
  ...(await original<typeof import('../composables/useLocalBooks')>()),
  useLocalBooks: () => ({ addLocalBook }),
}))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
})

async function toLastStep(...names: string[]) {
  const w = mount(WelcomeView, { global: { plugins: [i18n], stubs: { transition: true }, directives: { ripple: {} } } })
  const press = (text: string) =>
    w
      .findAll('button')
      .find((b) => b.text().includes(text))!
      .trigger('click')
  await press('Продолжить')
  const input = w.get('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: names.map((name) => new File(['x'], name)) })
  await input.trigger('change')
  await press('Продолжить')
  return { w, press }
}

it('the first book gets its files in reading order and opens in My Library', async () => {
  const { press } = await toLastStep('Чехов - 10.mp3', 'Чехов - 2.mp3')
  await press('Начать слушать')
  await flushPromises()
  expect(addLocalBook.mock.calls[0]![0].map((f: File) => f.name)).toEqual(['Чехов - 2.mp3', 'Чехов - 10.mp3'])
  expect(push).toHaveBeenCalledWith('/my-library')
})

it('a book that could not be added is not "done": the reason is said, the files stay', async () => {
  addLocalBook.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'))
  const { w, press } = await toLastStep('1.mp3')
  await press('Начать слушать')
  await flushPromises()
  expect(toast.error).toHaveBeenCalledWith('Не хватает места. Удалите ненужные книги и попробуйте снова')
  expect(push).not.toHaveBeenCalled()
  expect(w.text()).toContain('Файлов: 1')
})
