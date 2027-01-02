import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import realI18n from '../i18n'

/**
 * The free plan never adds more than 5 books from the scan — also when Play's answer arrives after the books were ticked.
 */

const limited = ref(false)
const accessDenied = ref<false | 'ask' | 'settings'>(false)
const scan = vi.fn(async () => (accessDenied.value ? [] : found))
const openAccessSettings = vi.fn()
const addFsBooks = vi.fn()
const found = Array.from({ length: 7 }, (_, i) => ({
  id: `fs:Book ${i + 1}`,
  title: `Book ${i + 1}`,
  author: '',
  folderPath: `Audiobooks/Book ${i + 1}`,
  tracks: [
    { index: 0, filename: '01.mp3', path: '', duration: 0 },
    { index: 1, filename: '02.mp3', path: '', duration: 0 },
  ],
  sizeBytes: 1,
  synced: false,
  addedAt: '',
}))

vi.mock('../composables/useFileScanner', () => ({
  useFileScanner: () => ({
    scan,
    accessDenied,
    openAccessSettings,
    fsBooks: ref({}),
    addFsBooks,
    scanning: ref(false),
    scanProgress: ref(''),
    abortScan: vi.fn(),
  }),
  isLikelyNotBook: () => false,
}))
const updated = ref<typeof found>([])
vi.mock('../composables/useFolderChanges', () => ({
  useFolderChanges: () => ({ applyFolderChanges: async () => updated.value }),
}))
vi.mock('../composables/usePro', () => ({ usePro: () => ({ limited }), FREE_BOOKS: 5 }))
vi.mock('../composables/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock('../composables/useTelemetry', () => ({ useTracking: () => ({ track: vi.fn() }) }))
vi.mock('../composables/usePlayer', () => ({ usePlayer: () => ({ isPlayerVisible: ref(false) }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

describe('ScanResultsView', () => {
  it('does not add more than 5 books when the limit switched on after the books were ticked', async () => {
    const { default: ScanResultsView } = await import('./ScanResultsView.vue')
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      missingWarn: false,
      fallbackWarn: false,
      messages: { en: {} },
    })
    const w = mount(ScanResultsView, {
      global: {
        plugins: [i18n],
        stubs: {
          RouterLink: RouterLinkStub,
          PaywallModal: { props: ['open'], template: '<div class="paywall">{{ open }}</div>' },
        },
        directives: { ripple: {} },
      },
    })
    await flushPromises()

    // Scan finished while Play had not answered yet: no limits, all 7 ticked
    limited.value = true
    const buttons = w.findAll('button')
    await buttons[buttons.length - 1]!.trigger('click') // "Add N books"
    await flushPromises()

    expect(addFsBooks).not.toHaveBeenCalled()
    expect(w.find('.paywall').text()).toBe('true')
  })

  it('makes each book a named button with the current checkbox state', async () => {
    limited.value = false
    accessDenied.value = false
    vi.clearAllMocks()
    const { default: ScanResultsView } = await import('./ScanResultsView.vue')
    const w = mount(ScanResultsView, {
      global: {
        plugins: [realI18n],
        stubs: { PaywallModal: true, RouterLink: RouterLinkStub },
        directives: { ripple: {} },
      },
    })
    try {
      await flushPromises()
      const controls = w.findAll('button[role="checkbox"]')
      expect(controls.map((control) => control.attributes('aria-label'))).toEqual(found.map((book) => book.title))
      expect(controls.map((control) => control.attributes('aria-checked'))).toEqual(found.map(() => 'true'))
      const first = controls[0]!
      expect(first.attributes('type')).toBe('button')
      await first.trigger('click')
      expect(first.attributes('aria-checked')).toBe('false')
      await first.trigger('click')
      expect(first.attributes('aria-checked')).toBe('true')
      expect(addFsBooks).not.toHaveBeenCalled()
    } finally {
      w.unmount()
    }
  })
})

describe('no access to files', () => {
  beforeEach(() => {
    realI18n.global.locale.value = 'ru'
    limited.value = false
    vi.clearAllMocks()
  })

  async function open() {
    const { default: ScanResultsView } = await import('./ScanResultsView.vue')
    const w = mount(ScanResultsView, {
      global: {
        plugins: [realI18n],
        stubs: { PaywallModal: true, RouterLink: RouterLinkStub },
        directives: { ripple: {} },
      },
    })
    await flushPromises()
    return w
  }

  it('is said as such, and the button asks again', async () => {
    accessDenied.value = 'ask'
    const w = await open()
    expect(w.get('h1').text()).toBe('Нет доступа к аудиофайлам')
    expect(w.text()).not.toContain('не найдены')
    expect(w.getComponent(RouterLinkStub).props('to')).toEqual({ path: '/upload', query: { tab: 'local' } })

    scan.mockImplementationOnce(async () => {
      accessDenied.value = false
      return found
    })
    await w.get('button.btn-primary').trigger('click')
    await flushPromises()
    expect(scan).toHaveBeenCalledTimes(2)
    expect(w.text()).toContain('Book 7')
    w.unmount()
  })

  it('after the last refusal the button opens the settings, and the scan runs on the way back', async () => {
    accessDenied.value = 'settings'
    const w = await open()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(scan).toHaveBeenCalledTimes(1)

    expect(w.get('button.btn-primary').text()).toBe('Открыть настройки')
    await w.get('button.btn-primary').trigger('click')
    expect(openAccessSettings).toHaveBeenCalled()
    accessDenied.value = false
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(scan).toHaveBeenCalledTimes(2)
    expect(w.text()).toContain('Book 7')
    w.unmount()
  })

  it('that nothing was found is said once', async () => {
    accessDenied.value = false
    scan.mockResolvedValueOnce([])
    const w = await open()
    expect(w.text()).toBe('Аудиокниги не найденыВыбрать файлы')
    w.unmount()
  })

  it('books whose folders have changed are named, alone and beside the new ones', async () => {
    accessDenied.value = false
    updated.value = found.slice(0, 1)
    scan.mockResolvedValueOnce([])
    let w = await open()
    expect(w.get('h1').text()).toBe('Обновлена 1 книга')
    expect(w.text()).not.toContain('не найдены')
    expect(w.getComponent('[data-testid="updated-book"]').text()).toContain('Book 1')
    w.unmount()
    w = await open()
    expect([w.get('h1').text(), w.get('h2').text()]).toEqual(['Найдено 7 книг', 'Обновлена 1 книга'])
    updated.value = []
    w.unmount()
  })
})
