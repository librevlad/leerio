import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import i18n from '../i18n'
import { UnplayableFilesError } from '../composables/useLocalBooks'
import UploadView from './UploadView.vue'

const env = vi.hoisted(() => ({ native: false, server: true, signedIn: true, youtube: true }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native, getPlatform: () => (env.native ? 'android' : 'web') },
  registerPlugin: () => ({}),
}))
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ serverReachable: ref(env.server), isLoggedIn: ref(env.signedIn) }),
}))
vi.mock('@/composables/useServerFeatures', () => ({ useServerFeatures: () => ({ youtube: ref(env.youtube) }) }))
vi.mock('@/composables/useNetwork', () => ({ useNetwork: () => ({ isOnline: ref(true), saidByBar: () => false }) }))
vi.mock('@/composables/usePlayer', () => ({ usePlayer: () => ({ loadBook: vi.fn(async () => {}) }) }))
vi.mock('@/composables/useTelemetry', () => ({ useTracking: () => ({ track: vi.fn() }) }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const addLocalBook = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useLocalBooks', async (original) => ({
  ...(await original<typeof import('../composables/useLocalBooks')>()),
  useLocalBooks: () => ({ addLocalBook }),
}))
vi.mock('@/api', () => ({
  api: { getTTSEngines: vi.fn(async () => []), getTTSVoices: vi.fn(async () => []) },
  apiUrl: (path: string) => path,
}))

const page = { template: '<p>page</p>' }
let mounted: VueWrapper

async function open(query = '') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/upload', component: UploadView },
      { path: '/:rest(.*)', component: page },
    ],
  })
  await router.push(`/upload${query}`)
  mounted = mount(
    { template: '<router-view />' },
    { global: { plugins: [i18n, router], stubs: { teleport: true }, directives: { ripple: {} } } },
  )
  await flushPromises()
  return { w: mounted, router, path: () => router.currentRoute.value.path }
}

async function pick(w: VueWrapper, ...names: string[]) {
  const input = w.get('input[type="file"][multiple]')
  Object.defineProperty(input.element, 'files', {
    value: names.map((name) => new File(['x'], name)),
    configurable: true,
  })
  await input.trigger('change')
}
const names = (w: VueWrapper) => w.findAll('[data-testid="chapter"] span.line-clamp-2').map((s) => s.text())
const tabs = (w: VueWrapper) => w.findAll('.scrollbar-hide button').map((b) => b.text())
const submit = (w: VueWrapper) => w.get('button.btn-primary').trigger('click')
const answer = vi.fn(() => true)

beforeEach(() => {
  i18n.global.locale.value = 'ru'
  Object.assign(env, { native: false, server: true, signedIn: true, youtube: true })
  vi.clearAllMocks()
  answer.mockReturnValue(true)
  vi.stubGlobal('confirm', answer)
  addLocalBook.mockImplementation(async (files: File[], meta) => ({ id: 'lb:1', tracks: files, ...meta }))
})
afterEach(() => {
  mounted.unmount()
  vi.unstubAllGlobals()
})

describe('files of a new book', () => {
  it('stand in reading order, and can be moved and left out before saving', async () => {
    const { w, path } = await open()
    await pick(w, '10.mp3', '2.mp3', '1.mp3')
    expect(names(w)).toEqual(['1.mp3', '2.mp3', '10.mp3'])

    const up = w.get('button[aria-label="Поднять «10.mp3»"]')
    expect(up.classes()).toEqual(expect.arrayContaining(['h-11', 'w-11']))
    await up.trigger('click')
    await w.get('button[aria-label="Опустить «1.mp3»"]').trigger('click')
    await w.get('button[aria-label="Убрать «2.mp3»"]').trigger('click')
    expect(names(w)).toEqual(['10.mp3', '1.mp3'])

    await w.get('input[placeholder="Название книги"]').setValue('Книга')
    await submit(w)
    await flushPromises()
    expect(addLocalBook.mock.calls[0]![0].map((f: File) => f.name)).toEqual(['10.mp3', '1.mp3'])
    expect(addLocalBook.mock.calls[0]![1].title).toBe('Книга')
    expect(answer).not.toHaveBeenCalled()
    expect(path()).toBe('/book/lb:1')
  })

  it('a file that does not play is named, and the form stays filled in', async () => {
    addLocalBook.mockRejectedValue(new UnplayableFilesError(['2.mp3']))
    const { w, path } = await open()
    await pick(w, '1.mp3', '2.mp3')
    await w.get('input[placeholder="Название книги"]').setValue('Книга')
    await submit(w)
    await flushPromises()
    expect(toast.error).toHaveBeenCalledWith('Не воспроизводится: 2.mp3')
    expect(toast.success).not.toHaveBeenCalled()
    expect(names(w)).toEqual(['1.mp3', '2.mp3'])
    expect(path()).toBe('/upload')
  })
})

describe('a book just added', () => {
  it('takes the place of the form: Back does not lead to an empty one', async () => {
    const { w, router } = await open()
    const replace = vi.spyOn(router, 'replace')
    await pick(w, 'Кобзар 1.mp3', 'Кобзар 2.mp3')
    await submit(w)
    await flushPromises()
    expect(addLocalBook.mock.calls[0]![1].title).toBe('Кобзар')
    expect(replace).toHaveBeenCalledWith('/book/lb:1')
  })

  it('files named "Глава 1…" leave the title to the listener; what they typed is not touched', async () => {
    const { w } = await open()
    const title = () => (w.get('input[placeholder="Название книги"]').element as HTMLInputElement).value
    await pick(w, 'Кобзар 1.mp3')
    expect(title()).toBe('Кобзар 1')
    await pick(w, 'Кобзар 2.mp3')
    expect(title()).toBe('Кобзар')
    await w.get('button[aria-label="Убрать «Кобзар 1.mp3»"]').trigger('click')
    await w.get('button[aria-label="Убрать «Кобзар 2.mp3»"]').trigger('click')
    await pick(w, 'Глава 1.mp3', 'Глава 2.mp3')
    expect(title()).toBe('')
    await w.get('input[placeholder="Название книги"]').setValue('Своя')
    await pick(w, 'Глава 3.mp3')
    expect(title()).toBe('Своя')
  })
})

it('the chosen tab is brought into sight', async () => {
  const into = vi.fn()
  Element.prototype.scrollIntoView = function () {
    into(this.textContent!.trim())
  }
  const { w } = await open()
  expect(into).toHaveBeenLastCalledWith('С устройства')
  await w.findAll('.scrollbar-hide button')[0]!.trigger('click')
  await flushPromises()
  expect(into).toHaveBeenLastCalledWith('Загрузить на сервер')
})

describe('leaving with something entered', () => {
  it('asks first, and "cancel" stays on the page', async () => {
    const { w, router, path } = await open()
    await pick(w, '1.mp3')
    answer.mockReturnValue(false)
    await router.push('/library')
    expect(answer).toHaveBeenCalledWith('Книга ещё не добавлена. Уйти со страницы?')
    expect(path()).toBe('/upload')
    answer.mockReturnValue(true)
    await router.push('/library')
    expect(path()).toBe('/library')
  })

  it('an empty form is left without a question', async () => {
    const { router, path } = await open()
    await router.push('/library')
    expect(answer).not.toHaveBeenCalled()
    expect(path()).toBe('/library')
  })

  it('another tab and back: everything entered is still there, and still asked about', async () => {
    const { w, router } = await open()
    await pick(w, '1.mp3')
    const [server, , device] = w.findAll('.scrollbar-hide button')
    await server!.trigger('click')
    expect(names(w)).toEqual([])
    answer.mockReturnValue(false)
    await router.push('/library')
    expect(answer).toHaveBeenCalledTimes(1)
    await device!.trigger('click')
    expect(names(w)).toEqual(['1.mp3'])
  })
})

describe('every tab does what it says', () => {
  it('the server upload takes the archive that its menu entry names', async () => {
    const { w } = await open('?tab=upload')
    expect(w.text()).toContain('ZIP')
    expect(w.get('input[multiple]').attributes('accept')).toContain('.zip')
    await pick(w, 'book.zip', 'notes.txt')
    expect(names(w)).toEqual(['book.zip'])
  })

  it('YouTube opens its page at once', async () => {
    const { w, path } = await open()
    await w
      .findAll('.scrollbar-hide button')
      .find((b) => b.text() === 'YouTube')!
      .trigger('click')
    await flushPromises()
    expect(path()).toBe('/youtube-import')
  })

  it('YouTube is not there when the server cannot import from it', async () => {
    env.youtube = false
    const { w } = await open()
    expect(tabs(w)).toEqual(['Загрузить на сервер', 'Озвучить документ', 'С устройства'])
  })

  it.each(['upload', 'tts'])('a guest at "%s" is led to the sign-in instead of a form', async (tab) => {
    env.signedIn = false
    const { w, path } = await open(`?tab=${tab}`)
    expect(w.find('input').exists()).toBe(false)
    expect(w.text()).toContain('Войдите в аккаунт')
    await w
      .findAll('button')
      .find((b) => b.text() === 'Войти')!
      .trigger('click')
    await flushPromises()
    expect(path()).toBe('/login')
  })

  it('a guest adds files to the device', async () => {
    env.signedIn = false
    expect((await open('?tab=local')).w.find('input[multiple]').exists()).toBe(true)
  })

  it('the APK without the server offers only files of the device', async () => {
    Object.assign(env, { native: true, server: false })
    const { w } = await open('?tab=upload')
    expect(tabs(w)).toEqual([])
    expect(w.text()).toContain('Добавить на устройство')
  })
})
