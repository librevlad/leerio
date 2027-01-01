import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../../i18n'
import AddBookFab from './AddBookFab.vue'

const env = vi.hoisted(() => ({ native: true, server: false, youtube: false }))
const push = vi.hoisted(() => vi.fn())
const job = vi.hoisted(() => ({ state: 'idle', resumable: false }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => env.native } }))
vi.mock('../../composables/usePlayer', () => ({ usePlayer: () => ({ isPlayerVisible: ref(false) }) }))
vi.mock('../../composables/useAuth', () => ({ useAuth: () => ({ serverReachable: ref(env.server) }) }))
vi.mock('../../composables/useServerFeatures', () => ({ useServerFeatures: () => ({ youtube: ref(env.youtube) }) }))
vi.mock('../../composables/useNarration', () => ({
  useNarration: () => ({
    status: ref({ state: job.state }),
    resumable: ref(job.resumable),
    pickedFile: ref(null),
  }),
}))
vi.mock('../../composables/useCloud', () => ({ useCloud: () => ({ available: ref(false), init: vi.fn() }) }))

async function menu() {
  const w = mount(AddBookFab, { global: { plugins: [i18n], stubs: { teleport: true } } })
  await w.get('button[aria-label="Добавить книгу"]').trigger('click')
  const items = () => w.findAll('[role="menuitem"]')
  return {
    texts: items().map((i) => i.text().replace(/^\S+?(?=[А-ЯA-Z\s])\s*/u, '')),
    choose: (text: string) =>
      items()
        .find((i) => i.text().includes(text))!
        .trigger('click'),
  }
}

beforeEach(() => {
  i18n.global.locale.value = 'ru'
  Object.assign(env, { native: true, server: false, youtube: false })
})
afterEach(() => push.mockClear())

it('APK without the server: files of the device can be added, nothing explains itself', async () => {
  const { texts, choose } = await menu()
  expect(texts).toEqual(['Найти книги на устройстве', 'Выбрать файлы', 'Озвучить книгу'])
  await choose('Выбрать файлы')
  expect(push).toHaveBeenCalledWith('/upload?tab=local')
})

it('the web: names only, and the server entry leads to its own tab', async () => {
  Object.assign(env, { native: false, server: true })
  const { texts, choose } = await menu()
  expect(texts).toEqual(['Загрузить на сервер', 'Выбрать файлы', 'Озвучить текст'])
  await choose('Загрузить на сервер')
  expect(push).toHaveBeenCalledWith('/upload?tab=upload')
})

it('a server that can import from YouTube offers it', async () => {
  Object.assign(env, { native: false, server: true, youtube: true })
  expect((await menu()).texts).toContain('YouTube')
})

it.each([
  ['running', false, true],
  ['error', true, true],
  ['error', false, false],
  ['idle', false, false],
])('"Narrate a book" with a job %s (can go on: %s) opens it: %s', async (state, resumable, opens) => {
  Object.assign(job, { state, resumable })
  const pick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  await (await menu()).choose('Озвучить книгу')
  expect(push.mock.calls).toEqual(opens ? [['/narrate']] : [])
  expect(pick).toHaveBeenCalledTimes(opens ? 0 : 1)
  pick.mockRestore()
  Object.assign(job, { state: 'idle', resumable: false })
})

it('Back closes the menu, not the page', async () => {
  const w = mount(AddBookFab, { global: { plugins: [i18n], stubs: { teleport: true } } })
  await w.get('button[aria-label="Добавить книгу"]').trigger('click')
  const before = location.href
  history.back()
  await vi.waitFor(() => expect(w.find('[role="menu"]').exists()).toBe(false))
  expect(location.href).toBe(before)
})
