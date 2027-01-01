import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import type { CloudBook, CloudJob } from '../composables/useCloud'
import CloudView from './CloudView.vue'

const cloud = vi.hoisted(() => ({
  books: [] as CloudBook[],
  jobs: {} as Record<string, CloudJob>,
  cancel: vi.fn(async (_folder: string) => true),
}))
const device = vi.hoisted(() => ({ books: {} as Record<string, unknown> }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }) }))
vi.mock('../composables/useCloud', () => ({
  useCloud: () => ({
    available: ref(true),
    loading: ref(false),
    listError: ref(false),
    books: ref(cloud.books),
    jobs: ref(cloud.jobs),
    init: async () => {},
    refresh: async () => {},
    cancel: cloud.cancel,
  }),
}))
vi.mock('../composables/useFileScanner', async (original) => ({
  ...(await original<typeof import('../composables/useFileScanner')>()),
  useFileScanner: () => ({ fsBooks: ref(device.books) }),
}))
const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))

const book = (folder: string): CloudBook => ({ folder, files: [{ key: 'k', name: '01.mp3', size: 10 }], bytes: 10 })
const kobzar = book('Шевченко - Кобзар')

async function open() {
  const w = mount(CloudView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, PaywallModal: true } },
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  i18n.global.locale.value = 'ru'
  cloud.books = [kobzar]
  cloud.jobs = {}
  device.books = {}
  vi.clearAllMocks()
})

it('a renamed book is called here what the listener called it', async () => {
  device.books = {
    'fs:x': { id: 'fs:x', title: 'Мій Кобзар', author: 'Тарас', folderPath: `Audiobooks/${kobzar.folder}` },
  }
  const w = await open()
  expect(w.get('p.line-clamp-2').text()).toBe('Мій Кобзар')
  expect(w.text()).toContain('Тарас')
  expect(w.find('button[aria-label="Отменить скачивание"]').exists()).toBe(false)
})

it.each(['queued', 'downloading', 'failed'] as const)(
  'a book that is %s is cancelled after a question',
  async (state) => {
    cloud.jobs = { [kobzar.folder]: { state, done: 5, book: kobzar } }
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const cross = (await open()).get('button[aria-label="Отменить скачивание"]')
    await cross.trigger('click')
    expect(ask).toHaveBeenCalledWith('Отменить скачивание «Кобзар»?')
    expect(cloud.cancel).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    cloud.cancel.mockResolvedValueOnce(false)
    await cross.trigger('click')
    await flushPromises()
    expect(cloud.cancel).toHaveBeenCalledWith(kobzar.folder)
    expect(toast.error).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  },
)

it('a book that is not being downloaded has nothing to cancel; one gone from the cloud still has', async () => {
  expect((await open()).find('button[aria-label="Отменить скачивание"]').exists()).toBe(false)
  cloud.jobs = { Інша: { state: 'failed', done: 0, book: book('Інша') } }
  const w = await open()
  expect(w.findAll('p.line-clamp-2').map((p) => p.text())).toEqual(['Кобзар', 'Інша'])
  expect(w.findAll('button[aria-label="Отменить скачивание"]')).toHaveLength(1)
})
