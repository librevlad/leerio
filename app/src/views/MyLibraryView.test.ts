import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { useBooks } from '@/composables/useBooks'
import { useLocalData } from '@/composables/useLocalData'
import { syncRecords, useRecords } from '@/composables/useRecords'
import { clearAll } from '@/test/idbMemory'
import type { TTSJob } from '@/types'
import { ApiError } from '@/utils/apiError'
import MyLibraryView from './MyLibraryView.vue'

vi.mock('idb-keyval', () => import('@/test/idbMemory'))
const env = vi.hoisted(() => ({ native: true, server: false, cloud: false, signedIn: false }))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native, getPlatform: () => (env.native ? 'android' : 'web') },
  registerPlugin: () => ({}),
}))
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ serverReachable: ref(env.server), isLoggedIn: ref(env.signedIn), isGuest: ref(!env.signedIn) }),
}))
const { records, api } = await vi.hoisted(async () => {
  const records = (await import('../test/server')).fakeServer()
  return { records, api: { ...records.api, getBooks: vi.fn(), uploadBook: vi.fn(), removeTTSJob: vi.fn() } }
})
vi.mock('@/api', () => ({ apiUrl: (path: string) => path, api, coverUrl: () => '', userBookCoverUrl: () => '' }))
vi.mock('@/composables/useCloud', () => ({ useCloud: () => ({ available: ref(env.cloud) }) }))
const server = vi.hoisted(() => ({
  books: [] as Record<string, unknown>[],
  error: { value: null as unknown },
  load: vi.fn(async () => {}),
  loaded: true,
}))
const ttsJobs = ref<TTSJob[]>([])
const pollJob = vi.fn()
vi.mock('@/composables/useUserBooks', () => ({
  useUserBooks: () => ({
    userBooks: ref(server.books),
    ttsJobs,
    loading: ref(false),
    error: server.error,
    loaded: ref(server.loaded),
    loadUserBooks: server.load,
    loadTTSJobs: vi.fn(() => Promise.resolve()),
    deleteBook: vi.fn(),
    pollJob,
  }),
}))
const device = vi.hoisted(() => ({
  books: [] as ({ id: string } & Record<string, unknown>)[],
  linkToCloud: vi.fn(),
  markSent: vi.fn(),
}))
vi.mock('@/composables/useLocalBooks', () => ({
  useLocalBooks: () => ({
    localBooks: ref(device.books),
    removeLocalBook: vi.fn(),
    getLocalBook: (id: string) => device.books.find((book) => book.id === id),
    getLocalAudio: async (id: string, index: number) => new Blob([`${id}/${index}`]),
    linkToCloud: device.linkToCloud,
    markSent: device.markSent,
    loadLocalBooks: vi.fn(() => Promise.resolve()),
  }),
}))
const onPhone = vi.hoisted(() => ({ books: [] as Record<string, unknown>[] }))
vi.mock('@/composables/useDownloads', () => ({
  useDownloads: () => ({
    downloadedBooks: ref(onPhone.books),
    books: ref([]),
    downloadedPart: () => null,
    coverOf: () => '',
  }),
}))
const scanner = vi.hoisted(() => ({ books: {} as Record<string, unknown>, removed: [] as string[], fail: false }))
vi.mock('@/composables/useFileScanner', () => {
  const fsBooks = ref(scanner.books)
  return {
    useFileScanner: () => ({
      fsBooks,
      fetchMissingCovers: vi.fn(),
      removeFsBook: (id: string) => {
        if (scanner.fail) throw new Error('synthetic storage failure')
        scanner.removed.push(id)
        delete fsBooks.value[id]
      },
    }),
  }
})
const current = ref<{ id: string } | null>(null)
const closePlayer = vi.hoisted(() => vi.fn())
vi.mock('@/composables/usePlayer', () => ({
  forgetPlaceElsewhere: async () => {},
  usePlayer: () => ({ currentBook: current, closePlayer }),
  resumePosition: () => null,
}))
beforeEach(() => {
  env.signedIn = false
  server.error.value = null
  server.load.mockClear()
  api.getBooks.mockReset().mockResolvedValue([])
  useBooks().books.value = []
})
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))

async function emptyLibrary() {
  const w = mount(MyLibraryView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
  })
  await flushPromises()
  return w.findAllComponents(RouterLinkStub).map((l) => ({ to: l.props('to'), text: l.text() }))
}

describe('My Library, empty: every button leads somewhere that works', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'ru'
    Object.assign(env, { native: true, server: false, cloud: false })
  })

  it('APK without the server: no catalog or upload, the device folders instead', async () => {
    expect(await emptyLibrary()).toEqual([
      { to: '/collections', text: 'Коллекции' },
      { to: '/memory', text: 'Память книг' },
      { to: '/scan-results', text: 'Найти книги на устройстве' },
    ])
  })

  it('APK with a cloud key: the cloud first, then the device', async () => {
    env.cloud = true
    expect((await emptyLibrary()).map((l) => l.to)).toEqual(['/collections', '/memory', '/cloud', '/scan-results'])
  })

  it('APK with the server up, and the web app: catalog and upload as before', async () => {
    env.server = true
    expect((await emptyLibrary()).map((l) => l.to)).toEqual(['/collections', '/memory', '/library', '/upload'])
    env.native = false
    env.server = false
    expect((await emptyLibrary()).map((l) => l.to)).toEqual(['/collections', '/memory', '/library', '/upload'])
  })
})

describe('My Library: removing a book from the device folders', () => {
  const book = { id: 'fs:Харизма', title: 'Харизма', author: '', tracks: [{}, {}], folderPath: 'Audiobooks/Харизма' }

  beforeEach(() => {
    i18n.global.locale.value = 'ru'
    Object.assign(env, { native: true, server: false, cloud: false })
    scanner.books[book.id] = book
    scanner.removed.length = 0
    scanner.fail = false
    toast.success.mockClear()
    toast.error.mockClear()
    closePlayer.mockClear()
    current.value = null
  })

  async function tapTrash(answer: boolean) {
    const ask = vi.fn(() => answer)
    vi.stubGlobal('confirm', ask)
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
    })
    await flushPromises()
    const remove = w.get('button[aria-label="Удалить книгу"]')
    expect(remove.classes()).toContain('h-11')
    expect(remove.element.closest('a')).toBeNull()
    expect(remove.element.closest('.hidden')).toBeNull()
    await remove.trigger('click')
    await flushPromises()
    const question = (ask.mock.calls[0] as unknown[] | undefined)?.[0]
    vi.unstubAllGlobals()
    return { w, question }
  }

  it('the book leaves the list, and the question says the files stay', async () => {
    const { w, question } = await tapTrash(true)
    expect(question).toBe('Убрать «Харизма»? Прогресс, закладки и заметки удалятся, файлы останутся на устройстве')
    expect(scanner.removed).toEqual(['fs:Харизма'])
    expect(toast.success).toHaveBeenCalledWith('Убрано из библиотеки')
    expect(w.text()).not.toContain('Харизма')
  })

  it('a removed book stops playing; another one plays on', async () => {
    current.value = { id: 'fs:other' }
    await tapTrash(true)
    expect(closePlayer).not.toHaveBeenCalled()
    scanner.books[book.id] = book
    current.value = { id: book.id }
    await tapTrash(true)
    expect(closePlayer).toHaveBeenCalledTimes(1)
  })

  it('reports a failed metadata write and leaves the book for retry', async () => {
    scanner.fail = true
    current.value = { id: book.id }
    const { w } = await tapTrash(true)
    expect(scanner.removed).toEqual([])
    expect(closePlayer).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Ошибка удаления')
    expect(w.text()).toContain('Харизма')
  })

  it('"Cancel" leaves everything as it was', async () => {
    const { w } = await tapTrash(false)
    expect(scanner.removed).toEqual([])
    expect(toast.success).not.toHaveBeenCalled()
    expect(w.text()).toContain('Харизма')
  })
})

describe('My Library: search and order', () => {
  enableAutoUnmount(afterEach)
  const book = (title: string, author: string, addedAt: string) => ({
    id: `lb:${title}`,
    title,
    author,
    addedAt,
    tracks: [{}],
  })
  const many = [
    book('Книга 10', 'Чехов', '2026-01-03'),
    book('Книга 2', '', '2026-01-06'),
    book('Анна Каренина', 'Лев Толстой', '2026-01-01'),
    book('Вий', 'Гоголь', '2026-01-02'),
    book('Нос', 'Гоголь', '2026-01-05'),
    book('Мцыри', 'Лермонтов', '2026-01-04'),
  ]
  const titles = (w: ReturnType<typeof mount>) => w.findAll('p.line-clamp-2').map((p) => p.text())

  beforeEach(() => {
    localStorage.clear()
    for (const id of Object.keys(scanner.books)) delete scanner.books[id]
    i18n.global.locale.value = 'ru'
  })

  async function open(books: typeof device.books) {
    device.books = books
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
    })
    await flushPromises()
    return w
  }

  async function searchFor(w: ReturnType<typeof mount>, text: string) {
    vi.useFakeTimers()
    await w.get('input[type="text"]').setValue(text)
    await vi.advanceTimersByTimeAsync(400)
    vi.useRealTimers()
    await flushPromises()
  }

  it('a handful of books needs no search', async () => {
    const w = await open(many.slice(1))
    expect(w.find('input[type="text"]').exists()).toBe(false)
    expect(w.find('select').exists()).toBe(false)
  })

  it('finds by title and author; spaces are no query', async () => {
    const w = await open(many)
    await searchFor(w, ' толстой  анна ')
    expect(titles(w)).toEqual(['Анна Каренина'])
    await searchFor(w, '   ')
    expect(titles(w)).toHaveLength(6)
    await searchFor(w, 'нет такой')
    expect(w.text()).toContain('Ничего не найдено')
  })

  it.each([
    ['title', ['Анна Каренина', 'Вий', 'Книга 2', 'Книга 10', 'Мцыри', 'Нос']],
    ['author', ['Вий', 'Нос', 'Анна Каренина', 'Мцыри', 'Книга 10', 'Книга 2']],
    ['added', ['Книга 2', 'Нос', 'Мцыри', 'Книга 10', 'Вий', 'Анна Каренина']],
  ])('sorts by %s and remembers the choice', async (by, expected) => {
    const w = await open(many)
    await w.get('select').setValue(by)
    expect(titles(w)).toEqual(expected)
    expect(titles(await open(many))).toEqual(expected)
  })

  it('a tag shows its books and is found by the search', async () => {
    const { saveBookRecord } = useRecords()
    await saveBookRecord('tags', 'lb:Вий', ['страшне'])
    const w = await open(many)
    await w
      .findAll('button')
      .find((b) => b.text() === 'страшне')!
      .trigger('click')
    expect(titles(w)).toEqual(['Вий'])
    await searchFor(w, 'СТРАШНЕ')
    expect(titles(w)).toEqual(['Вий'])
  })
})

describe('My Library: books of the catalog', () => {
  const book = (id: string, title: string, more = {}) => ({ id, title, author: '', category: '', progress: 0, ...more })
  const titles = (w: ReturnType<typeof mount>) => w.findAll('p.line-clamp-2').map((p) => p.text())
  const local = useLocalData()

  beforeEach(() => {
    localStorage.clear()
    clearAll()
    for (const id of Object.keys(scanner.books)) delete scanner.books[id]
    device.books = []
    i18n.global.locale.value = 'ru'
    Object.assign(env, { native: false, server: true, signedIn: true })
    toast.success.mockClear()
  })

  async function open() {
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
    })
    await flushPromises()
    return w
  }

  it('a status, progress or a tag puts a book here; "not interested" and the rest stay in the catalog', async () => {
    await useRecords().saveBookRecord('tags', '3', ['дорога'])
    api.getBooks.mockResolvedValue([
      book('1', 'Кобзар', { book_status: 'want_to_read' }),
      book('2', 'Вий', { progress: 12 }),
      book('3', 'Нос'),
      book('4', 'Тигролови', { book_status: 'rejected' }),
      book('5', 'Мцыри'),
    ])
    const w = await open()
    expect(titles(w).sort()).toEqual(['Вий', 'Кобзар', 'Нос'])
    await w
      .findAll('button')
      .find((b) => b.text() === 'дорога')!
      .trigger('click')
    expect(titles(w)).toEqual(['Нос'])
  })

  it('a guest has them by what is kept on the device', async () => {
    env.signedIn = false
    await local.setRecord('statuses', '1', 'reading')
    api.getBooks.mockResolvedValue([book('1', 'Кобзар'), book('2', 'Вий')])
    expect(titles(await open())).toEqual(['Кобзар'])
  })

  it('a finished book is marked, wherever it lives', async () => {
    await local.setRecord('statuses', 'lb:1', 'done')
    device.books = [
      { id: 'lb:1', title: 'Своя', author: '', addedAt: '', tracks: [{}] },
      { id: 'lb:2', title: 'Друга', author: '', addedAt: '', tracks: [{}] },
    ]
    api.getBooks.mockResolvedValue([book('1', 'Кобзар', { book_status: 'done' })])
    const rows = (await open()).findAll('.group').map((row) => row.text())
    expect(rows.filter((text) => text.includes('Прослушано'))).toEqual(
      ['СвояПрослушано', 'КобзарПрослушано'].map((t) => expect.stringContaining(t)),
    )
  })

  it('a mark taken off is off here too while the catalog does not come', async () => {
    env.signedIn = false
    await useRecords().saveBookRecord('statuses', '1', 'done')
    await useRecords().saveBookRecord('tags', '1', ['дорога'])
    api.getBooks.mockResolvedValueOnce([book('1', 'Кобзар')])
    const w = await open()
    expect(w.text()).toContain('Прослушано')
    w.unmount()
    await useRecords().saveBookRecord('statuses', '1', '')
    api.getBooks.mockRejectedValue(new TypeError('Failed to fetch'))
    const again = await open()
    expect(titles(again)).toEqual(['Кобзар'])
    expect(again.text()).not.toContain('Прослушано')
  })

  it('is taken out with its status, progress and tags', async () => {
    vi.stubGlobal('confirm', () => true)
    await useRecords().saveBookRecord('tags', '1', ['дорога'])
    await local.setProgress('1', 40)
    await local.setRecord('statuses', '1', 'reading')
    await syncRecords()
    expect(records.data).toMatchObject({
      statuses: { '1': 'reading' },
      tags: { '1': ['дорога'] },
      progress: { '1': 40 },
    })
    api.getBooks.mockResolvedValueOnce([book('1', 'Кобзар', { book_status: 'reading', progress: 40 })])
    api.getBooks.mockResolvedValueOnce([book('1', 'Кобзар')])
    const w = await open()
    await w.get('button[aria-label="Удалить книгу"]').trigger('click')
    await flushPromises()
    await syncRecords([])
    expect(records.data).toMatchObject({ statuses: {}, tags: {}, progress: {} })
    expect(titles(w)).toEqual([])
    vi.unstubAllGlobals()
  })

  it.each([
    ['an empty list', []],
    ['books of the device', [{ id: 'lb:1', title: 'Своя', author: '', addedAt: '', tracks: [{}] }]],
  ])('the server failed: an error with a retry next to %s, never "empty"', async (_name, books) => {
    device.books = books
    server.error.value = new ApiError(500, 'boom')
    const w = await open()
    expect(titles(w)).toEqual(books.map((b) => b.title))
    expect(w.text()).toContain('Сервер Leerio не отвечает')
    expect(w.text()).not.toContain('Ваша библиотека пуста')
    server.load.mockClear()
    await w
      .findAll('button')
      .find((b) => b.text() === 'Повторить')!
      .trigger('click')
    expect(server.load).toHaveBeenCalled()
  })
})

describe('My Library: a book of the device is sent to the server', () => {
  const press = async () => {
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
    })
    await flushPromises()
    await w.get('button[aria-label="Загрузить в облако"]').trigger('click')
    await flushPromises()
    return w
  }

  beforeEach(() => {
    i18n.global.locale.value = 'ru'
    Object.assign(env, { native: false, server: true, signedIn: true })
    device.linkToCloud.mockClear()
    toast.error.mockClear()
    // The site forbids itself to fetch blob: and data: addresses
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    device.books = [
      {
        id: 'lb:1',
        title: 'Кобзар',
        author: 'Шевченко',
        addedAt: '',
        coverDataUrl: `data:image/jpeg;base64,${btoa('cover')}`,
        tracks: [0, 1].map((index) => ({ index, filename: `${index + 1}.mp3` })),
      },
    ]
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    device.books = []
  })

  it('with its chapters and its cover', async () => {
    api.uploadBook.mockResolvedValueOnce({ id: 'ub:me:kobzar' })
    await press()
    const form = api.uploadBook.mock.lastCall![0] as FormData
    const files = form.getAll('files') as File[]
    expect(files.map((f) => f.name)).toEqual(['1.mp3', '2.mp3'])
    expect(await files[1]!.text()).toBe('lb:1/1')
    expect(await (form.get('cover') as File).text()).toBe('cover')
    expect(device.linkToCloud).toHaveBeenCalledWith('lb:1', 'ub:me:kobzar')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the server took it and its answer was lost: the copy is known by what was sent', async () => {
    device.markSent.mockImplementationOnce(() => void (device.books[0]!.synced = true))
    api.uploadBook.mockImplementationOnce(async () => {
      server.books.push({ id: 'ub:me:kobzar', title: 'Кобзар', author: 'Шевченко', source: 'upload', mp3_count: 2 })
      throw new TypeError('Failed to fetch')
    })
    await press()
    server.books = []
    expect(device.markSent).toHaveBeenCalledWith('lb:1', [])
    expect(device.linkToCloud).toHaveBeenCalledWith('lb:1', 'ub:me:kobzar')
  })

  it('over the free limit: the limit is named, not "no access"', async () => {
    api.uploadBook.mockRejectedValueOnce(new ApiError(403, 'limit_reached'))
    const w = await press()
    expect(w.findComponent({ name: 'PaywallModal' }).props('open')).toBe(true)
    expect(device.markSent).toHaveBeenLastCalledWith('lb:1')
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('My Library: a book of the device and its copy on the server', () => {
  const copy = { id: 'ub:me:kobzar', title: 'Кобзар', author: 'Шевченко', has_cover: false, mp3_count: 1 }
  const meta = { title: 'Мій Кобзар', author: 'Шевченко', addedAt: '', tracks: [{}] }

  beforeEach(() => {
    i18n.global.locale.value = 'ru'
    Object.assign(env, { native: true, server: true, signedIn: true })
    for (const id of Object.keys(scanner.books)) delete scanner.books[id]
    server.books = [copy]
  })
  afterEach(() => {
    for (const id of Object.keys(scanner.books)) delete scanner.books[id]
    server.books = []
    device.books = []
    onPhone.books = []
    server.loaded = true
  })

  const titles = async () => {
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
    })
    await flushPromises()
    return w.findAll('p.line-clamp-2').map((p) => p.text())
  }

  it.each(['fs:x', 'lb:x'])('%s: one row for both', async (id) => {
    const book = { ...meta, id, folderPath: 'Audiobooks/x', cloudId: copy.id }
    if (id.startsWith('fs:')) scanner.books[id] = book
    else device.books = [book]
    expect(await titles()).toEqual(['Мій Кобзар'])
  })

  it.each(['fs:x', 'lb:x'])('%s: one row without a connection too, with the copy downloaded', async (id) => {
    const book = { ...meta, id, folderPath: 'Audiobooks/x', cloudId: copy.id }
    if (id.startsWith('fs:')) scanner.books[id] = book
    else device.books = [book]
    server.books = []
    onPhone.books = [{ bookId: copy.id, title: copy.title, tracks: [{}] }]
    expect(await titles()).toEqual(['Мій Кобзар'])
  })

  it('a book that was sent is offered for sending only when it is known that the copy is gone', async () => {
    device.books = [{ ...meta, id: 'lb:x', cloudId: copy.id }]
    server.books = []
    const canSend = async () => {
      const w = mount(MyLibraryView, {
        global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
      })
      await flushPromises()
      return w.find('button[aria-label="Загрузить в облако"]').exists()
    }
    server.loaded = false
    expect(await canSend()).toBe(false)
    server.loaded = true
    expect(await canSend()).toBe(true)
  })

  it('a book without a copy here hides nothing', async () => {
    scanner.books['fs:x'] = { ...meta, id: 'fs:x', folderPath: 'Audiobooks/x', cloudId: 'ub:other:kobzar' }
    expect((await titles()).sort()).toEqual(['Кобзар', 'Мій Кобзар'])
  })
})

describe('My Library: narration on the server', () => {
  const job = { id: 'j', slug: 'kobzar', title: 'Кобзар', total_chapters: 5, done_chapters: 2, progress: 40 } as TTSJob
  const open = async (...jobs: Partial<TTSJob>[]) => {
    ttsJobs.value = jobs.map((more) => ({ ...job, ...more }))
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true, PaywallModal: true } },
    })
    await flushPromises()
    return {
      rows: () => w.findAll('[data-testid="narration"]'),
      at: (label: string) => w.get(`[aria-label="${label}"]`),
    }
  }

  beforeEach(() => {
    i18n.global.locale.value = 'ru'
    api.removeTTSJob.mockReset().mockResolvedValue({ ok: true })
    closePlayer.mockClear()
    toast.error.mockClear()
    pollJob.mockClear()
    localStorage.setItem('leerio_data_owner', 'me')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    ttsJobs.value = []
    current.value = null
  })

  it('a failed one stays with its reason until it is taken away', async () => {
    const { rows, at } = await open({ status: 'error' }, { id: 'k', title: 'Скан', status: 'error', no_text: true })
    expect(rows().map((row) => row.get('p').text())).toEqual(['Не удалось озвучить документ', 'В файле нет текста.'])
    expect(pollJob).not.toHaveBeenCalled()
    await at('Убрать «Скан» из списка').trigger('click')
    await flushPromises()
    expect(api.removeTTSJob).toHaveBeenCalledWith('k')
    expect(rows()).toHaveLength(1)
  })

  it('one that fails while it is watched turns into a failed row', async () => {
    const { rows } = await open({ status: 'processing' }, { id: 'd', status: 'done' })
    expect(rows()).toHaveLength(1)
    pollJob.mock.calls[0]![1]({ ...job, status: 'error' })
    await flushPromises()
    expect(rows()[0]!.text()).toContain('Не удалось озвучить документ')
  })

  it('a running one is cancelled after a question, and its book is no longer played', async () => {
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const { sessionAccount } = await import('@/utils/sessionAccount')
    const id = `ub:${sessionAccount()}:kobzar`
    await useLocalData().setProgress(id, 20)
    current.value = { id }
    const { rows, at } = await open({ status: 'processing' })
    await at('Отменить озвучку «Кобзар»').trigger('click')
    expect(ask).toHaveBeenCalledWith('Отменить озвучку «Кобзар»? Готовые главы удалятся')
    expect(api.removeTTSJob).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    await at('Отменить озвучку «Кобзар»').trigger('click')
    await flushPromises()
    expect(rows()).toHaveLength(0)
    expect(closePlayer).toHaveBeenCalled()
    expect(await useLocalData().getAllProgress()).not.toHaveProperty([id])
  })

  it('without a connection it goes on, and the row stays', async () => {
    vi.stubGlobal('confirm', () => true)
    api.removeTTSJob.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { rows, at } = await open({ status: 'processing' })
    await at('Отменить озвучку «Кобзар»').trigger('click')
    await flushPromises()
    expect(rows()).toHaveLength(1)
    expect(toast.error).toHaveBeenCalledWith('Нет связи с сервером Leerio. Проверьте интернет')
  })
})
