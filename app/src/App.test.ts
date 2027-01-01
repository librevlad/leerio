import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import i18n from './i18n'
import { clearAll } from './test/idbMemory'
import type { Book } from './types'
import { useLocalData } from './composables/useLocalData'
import { useToast } from './composables/useToast'

vi.mock('idb-keyval', () => import('./test/idbMemory'))
const authLoading = ref(false)
const protocolMismatch = ref(false)
vi.mock('./composables/useAuth', () => ({
  useAuth: () => ({ loading: authLoading, protocolMismatch, isLoggedIn: ref(false) }),
}))
const currentBook = ref<Book | null>(null)
const isPlayerVisible = ref(false)
const loadBook = vi.fn(async (book: Book) => void (currentBook.value = book))
const getBook = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ api: { getBook }, apiUrl: (path: string) => path }))
vi.mock('./composables/usePlayer', () => ({
  usePlayer: () => ({
    currentBook,
    isPlayerVisible,
    isFullscreen: ref(false),
    shownTime: { percent: 0 },
    formatTime: () => '',
    loadBook,
    closeFullscreen: vi.fn(),
  }),
}))
vi.mock('./composables/useDownloads', () => ({ useDownloads: () => ({ isNative: ref(false), init: vi.fn() }) }))
vi.mock('./composables/useCategories', () => ({ useCategories: () => ({ load: vi.fn() }) }))
vi.mock('./composables/useSync', () => ({ useSync: vi.fn() }))
vi.mock('./composables/useTelemetry', () => ({ useTracking: () => ({ track: vi.fn() }) }))
vi.mock('./composables/usePro', () => ({ usePro: () => ({}) }))
vi.mock('./composables/useFileScanner', () => ({
  useFileScanner: () => ({ validateFsBooks: vi.fn(), getFsBook: vi.fn(), checkFsBook: vi.fn(), fsBooks: ref({}) }),
}))
vi.mock('./components/player/FullscreenPlayer.vue', () => ({ default: { render: () => null } }))
vi.mock('./components/layout/AppSidebar.vue', () => ({
  default: {
    emits: ['update:collapsed'],
    render(this: { $emit: (event: string, value: boolean) => void }) {
      return h('nav', { onClick: () => this.$emit('update:collapsed', true) })
    },
  },
}))
vi.mock('./components/layout/BottomNav.vue', () => ({ default: { render: () => null } }))
vi.mock('/logo.png', () => ({ default: '/logo.png' }))

import App from './App.vue'

const broken = ref(false)
const Page = defineComponent({
  render() {
    if (broken.value) throw new Error('no')
    const fail = async () => {
      throw new TypeError('Failed to fetch')
    }
    return h('button', { id: 'page', onClick: fail }, 'page')
  },
})

async function openApp(path = '/library') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/library', name: 'library', component: Page, meta: { public: true } },
      { path: '/my-library', name: 'my-library', component: Page },
      { path: '/car', name: 'car', component: { template: '<p>car</p>' } },
    ],
  })
  await router.push(path)
  const w = mount(App, { global: { plugins: [i18n, router], stubs: { transition: false } } })
  await flushPromises()
  return w
}

beforeEach(() => {
  clearAll()
  localStorage.clear()
  getBook.mockReset()
  authLoading.value = false
  protocolMismatch.value = false
  broken.value = false
  currentBook.value = null
  i18n.global.locale.value = 'ru'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('App', () => {
  it('protocol transition is localized, non-modal, and leaves the library usable', async () => {
    const w = await openApp('/my-library')
    expect(w.find('[data-testid="protocol-transition"]').exists()).toBe(false)
    protocolMismatch.value = true
    await flushPromises()
    for (const locale of ['ru', 'uk', 'en'] as const) {
      i18n.global.locale.value = locale
      await flushPromises()
      const banner = w.get('[data-testid="protocol-transition"]')
      expect(banner.attributes('role')).toBe('status')
      expect(banner.text()).toBe(
        [
          i18n.global.t('errors.protocolTransition'),
          i18n.global.t('errors.protocolLocal'),
          i18n.global.t('errors.protocolUpdate'),
        ].join(' '),
      )
      expect(banner.text()).not.toContain('errors.protocolTransition')
      expect(w.find('#page').exists()).toBe(true)
    }
    protocolMismatch.value = false
    await flushPromises()
    expect(w.find('[data-testid="protocol-transition"]').exists()).toBe(false)
    w.unmount()
  })
  it('the mini player starts where the side menu ends', async () => {
    isPlayerVisible.value = true
    currentBook.value = { id: 'lb:1', title: 'Своя' } as Book
    const w = await openApp()
    const left = () =>
      [w.get('.mini-player-position'), w.get('main')].map((el) => /md:(left|ml)-\d+/.exec(el.classes().join(' '))![0])
    expect(left()).toEqual(['md:left-60', 'md:ml-60'])
    await w.get('nav').trigger('click')
    expect(left()).toEqual(['md:left-16', 'md:ml-16'])
    isPlayerVisible.value = false
  })

  it('while the auth check waits a public page shows a skeleton, not a black screen', async () => {
    authLoading.value = true
    const w = await openApp()
    expect(w.findAll('[data-testid="app-skeleton"] .skeleton').length).toBeGreaterThan(4)
    authLoading.value = false
    await flushPromises()
    expect(w.find('[data-testid="app-skeleton"]').exists()).toBe(false)
    expect(w.find('#page').exists()).toBe(true)
  })

  it('a failed press leaves the page and says what happened', async () => {
    const w = await openApp()
    await w.find('#page').trigger('click')
    await flushPromises()
    expect(w.find('#page').exists()).toBe(true)
    expect(w.text()).not.toContain('Произошла ошибка')
    expect(useToast().toasts.value.slice(-1)[0]).toMatchObject({
      type: 'error',
      message: 'Нет связи с сервером Leerio. Проверьте интернет',
    })
  })

  it('a page that cannot be drawn is replaced by the error, and the retry brings it back', async () => {
    const w = await openApp()
    broken.value = true
    await flushPromises()
    expect(w.text()).toBe('Произошла ошибкаПовторить')
    broken.value = false
    await w.find('button').trigger('click')
    await flushPromises()
    expect(w.find('#page').exists()).toBe(true)
  })

  it('a book that is listened to is kept for Memory; a book of the device is already there', async () => {
    await openApp()
    currentBook.value = { id: '7', title: 'Кобзар' } as Book
    await flushPromises()
    currentBook.value = { id: 'lb:1', title: 'Своя' } as Book
    await flushPromises()
    expect(await useLocalData().getKnownBooks()).toEqual([{ id: '7', title: 'Кобзар' }])
  })

  describe('car mode after a reload', () => {
    it('stays, with the book that was playing', async () => {
      localStorage.setItem('leerio_last_played', '{"id":"7"}')
      let answer = (_book: Book) => {}
      getBook.mockReturnValueOnce(new Promise<Book>((resolve) => (answer = resolve)))
      const w = await openApp('/car')
      await vi.waitFor(() => expect(getBook).toHaveBeenCalled())
      expect(w.text()).toBe('car')
      answer({ id: '7', title: 'Кобзар' } as Book)
      await flushPromises()
      expect(currentBook.value?.id).toBe('7')
      expect(w.text()).toBe('car')
    })

    it.each([
      ['nothing was playing', () => {}],
      [
        'the book cannot be opened',
        () => {
          localStorage.setItem('leerio_last_played', '{"id":"7"}')
          getBook.mockRejectedValueOnce(new TypeError('Failed to fetch'))
        },
      ],
    ])('gives way to the library when %s', async (_when, prepare) => {
      prepare()
      const w = await openApp('/car')
      await vi.waitFor(() => expect(w.find('#page').exists()).toBe(true))
    })
  })
})
