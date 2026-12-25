import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { useRecords } from '@/composables/useRecords'
import MyLibraryView from './MyLibraryView.vue'

vi.mock('idb-keyval', () => import('@/test/idbMemory'))
const env = vi.hoisted(() => ({ native: true, server: false, cloud: false }))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native, getPlatform: () => (env.native ? 'android' : 'web') },
  registerPlugin: () => ({}),
}))
vi.mock('@/composables/useAuth', () => ({ useAuth: () => ({ serverReachable: ref(env.server) }) }))
vi.mock('@/composables/useCloud', () => ({ useCloud: () => ({ available: ref(env.cloud) }) }))
vi.mock('@/composables/useUserBooks', () => ({
  useUserBooks: () => ({
    userBooks: ref([]),
    ttsJobs: ref([]),
    loading: ref(false),
    loadUserBooks: vi.fn(() => Promise.resolve()),
    loadTTSJobs: vi.fn(() => Promise.resolve()),
    deleteBook: vi.fn(),
    pollJob: vi.fn(),
  }),
}))
const device = vi.hoisted(() => ({ books: [] as unknown[] }))
vi.mock('@/composables/useLocalBooks', () => ({
  useLocalBooks: () => ({
    localBooks: ref(device.books),
    removeLocalBook: vi.fn(),
    getLocalBook: vi.fn(),
    getLocalAudioUrl: vi.fn(),
    loadLocalBooks: vi.fn(() => Promise.resolve()),
  }),
}))
vi.mock('@/composables/useDownloads', () => ({
  useDownloads: () => ({ downloadedBooks: ref([]), books: ref([]), isDownloaded: () => false, load: vi.fn() }),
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
  usePlayer: () => ({ currentBook: current, closePlayer }),
  resumePosition: () => null,
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))

async function emptyLibrary() {
  const w = mount(MyLibraryView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true } },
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

  it("APK with the owner's cloud key: the cloud first, then the device", async () => {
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
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true } },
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
    expect(question).toBe('Убрать «Харизма» из библиотеки? Файлы останутся на устройстве')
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

  async function open(books: unknown[]) {
    device.books = books
    const w = mount(MyLibraryView, {
      global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, AddBookFab: true } },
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
