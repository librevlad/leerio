import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import { useBookmarks } from '../composables/useBookmarks'
import { useLocalData } from '../composables/useLocalData'
import i18n from '../i18n'
import { clearAll } from '../test/idbMemory'
import { ApiError } from '../utils/apiError'
import BookDetailView from './BookDetailView.vue'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('../utils/cover', () => ({ smallCover: vi.fn(async () => 'data:image/jpeg;base64,new') }))
const route = vi.hoisted(() => ({ params: { id: '' } }))
const router = { push: vi.fn(), back: vi.fn() }
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => router }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => false },
  registerPlugin: () => ({ addListener: vi.fn(async () => ({ remove: vi.fn() })) }),
}))
const loggedIn = ref(true)
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn, user: ref(null) }) }))
const player = vi.hoisted(() => ({
  renameBook: vi.fn(),
  loadBook: vi.fn(),
  closePlayer: vi.fn(),
  togglePlay: vi.fn(),
  reorderTracks: vi.fn(),
}))
const current = ref<{ id: string } | null>(null)
const place = ref<{ trackIndex: number; seekPos: number; finished?: boolean } | null>(null)
vi.mock('../composables/usePlayer', () => ({
  usePlayer: () => ({ ...player, currentBook: current, isPlaying: ref(false) }),
  resumePosition: () => place.value,
  takeRemotePosition: async () => {},
}))

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const api = vi.hoisted(() => ({
  getBook: vi.fn(),
  updateUserBook: vi.fn(),
  updateOwnedBook: vi.fn(),
  getAllBookStatuses: vi.fn(async () => ({})),
  setBookStatus: vi.fn(),
  removeBookStatus: vi.fn(),
  deleteOwnedBook: vi.fn(),
}))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api, coverUrl: () => '', audioUrl: () => '' }))

const meta = { title: 'track 01', author: '', tracks: [], addedAt: '' }

async function openPage(id: string) {
  route.params.id = id
  const w = mount(BookDetailView, {
    global: {
      plugins: [i18n],
      stubs: { RouterLink: RouterLinkStub, BookChapters: true, PaywallModal: true, teleport: true },
      directives: { ripple: {} },
    },
  })
  await flushPromises()
  return w
}

async function correct(w: Awaited<ReturnType<typeof openPage>>, title: string, author: string) {
  await w.find('[data-testid="edit-book"]').trigger('click')
  await w.find('input[name="title"]').setValue(title)
  await w.find('input[name="author"]').setValue(author)
  await w.find('form').trigger('submit')
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  clearAll()
  vi.clearAllMocks()
  loggedIn.value = true
  i18n.global.locale.value = 'ru'
  current.value = place.value = null
  localStorage.setItem('leerio_fs_books', JSON.stringify({ 'fs:a': { ...meta, id: 'fs:a', folderPath: 'Books/a' } }))
  localStorage.setItem('leerio_local_books', JSON.stringify([{ ...meta, id: 'lb:b' }]))
})

describe('correcting the title and author', () => {
  it.each([
    ['fs:a', () => JSON.parse(localStorage.getItem('leerio_fs_books')!)['fs:a']],
    ['lb:b', () => JSON.parse(localStorage.getItem('leerio_local_books')!)[0]],
  ])('%s: stays on the phone and reaches the player', async (id, stored) => {
    const w = await openPage(id)
    await correct(w, ' Кобзар ', 'Тарас Шевченко')
    expect(stored()).toMatchObject({ title: 'Кобзар', author: 'Тарас Шевченко' })
    expect(w.find('h1').text()).toBe('Кобзар')
    expect(player.renameBook).toHaveBeenCalledWith(id, 'Кобзар', 'Тарас Шевченко')
    expect(w.find('form').exists()).toBe(false)
  })

  it('an uploaded and an owned book are corrected on the server', async () => {
    api.getBook.mockResolvedValueOnce({ ...meta, id: 'ub:u1:slug' })
    await correct(await openPage('ub:u1:slug'), 'A', 'B')
    expect(api.updateUserBook).toHaveBeenCalledWith('slug', 'A', 'B')
    api.getBook.mockResolvedValueOnce({ ...meta, id: '7', is_owned: true })
    await correct(await openPage('7'), 'A', 'B')
    expect(api.updateOwnedBook).toHaveBeenCalledWith('7', 'A', 'B')
  })

  it('keeps what was typed when saving fails, and never saves an empty title', async () => {
    api.getBook.mockResolvedValueOnce({ ...meta, id: '7', is_owned: true })
    api.updateOwnedBook.mockRejectedValueOnce(new Error('500'))
    const w = await openPage('7')
    await correct(w, 'A', 'B')
    expect(toast.error).toHaveBeenCalled()
    expect((w.find('input[name="title"]').element as HTMLInputElement).value).toBe('A')
    await w.find('input[name="title"]').setValue('  ')
    await w.find('form').trigger('submit')
    expect(api.updateOwnedBook).toHaveBeenCalledTimes(1)
  })

  it('a book of the public catalog has nothing to correct', async () => {
    api.getBook.mockResolvedValueOnce({ ...meta, id: '8' })
    expect((await openPage('8')).find('[data-testid="edit-book"]').exists()).toBe(false)
  })
})

/** A button the phone shows: nothing around it is reserved for wide screens */
function phoneButton(w: Awaited<ReturnType<typeof openPage>>, label: string) {
  const found = w.findAll('button').filter((b) => b.text() === label)
  expect(found.length).toBeLessThanOrEqual(1)
  for (let el: Element | null = found[0]?.element ?? null; el; el = el.parentElement) {
    expect(el.classList.contains('hidden')).toBe(false)
  }
  return found[0]
}
const lit = (w: Awaited<ReturnType<typeof openPage>>) =>
  w.findAll('button[aria-pressed="true"]').map((button) => button.text())

describe('actions of the book on a phone', () => {
  const catalog = { ...meta, id: '7', mp3_count: 3 }

  it('a catalog book can be downloaded and put into the library', async () => {
    api.getBook.mockResolvedValueOnce(catalog)
    const w = await openPage('7')
    expect(phoneButton(w, 'Скачать')).toBeDefined()
    expect(w.find('[data-testid="edit-book"]').exists()).toBe(false)
    await phoneButton(w, 'В библиотеку')!.trigger('click')
    await flushPromises()
    expect(api.setBookStatus).toHaveBeenCalledWith('7', 'want_to_read')
    expect(phoneButton(w, 'В библиотеку')).toBeUndefined()
    expect(lit(w)).toEqual(['Хочу прочесть'])
  })

  it('a book that is already on the device is not downloaded', async () => {
    const w = await openPage('lb:b')
    expect(phoneButton(w, 'Скачать')).toBeUndefined()
    expect(phoneButton(w, 'В библиотеку')).toBeUndefined()
    expect(phoneButton(await openPage('fs:a'), 'Скачать')).toBeUndefined()
  })

  it.each([
    ['fs:a', true],
    ['lb:b', true],
    ['fs:a', false],
    ['7', false],
  ])('the status of %s (signed in: %s) is seen at once and after a restart', async (id, signedIn) => {
    loggedIn.value = signedIn
    api.getBook.mockResolvedValue(catalog)
    const w = await openPage(id)
    await phoneButton(w, 'На паузе')!.trigger('click')
    await flushPromises()
    expect(lit(w)).toEqual(['На паузе'])
    expect(lit(await openPage(id))).toEqual(['На паузе'])
    expect(api.setBookStatus).not.toHaveBeenCalled()

    await phoneButton(w, 'На паузе')!.trigger('click')
    await flushPromises()
    expect(lit(w)).toEqual([])
  })

  it('a status the server did not take stays lit: the next sync sends it', async () => {
    api.getBook.mockResolvedValueOnce(catalog)
    api.setBookStatus.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const w = await openPage('7')
    await phoneButton(w, 'Слушаю')!.trigger('click')
    await flushPromises()
    expect(lit(w)).toEqual(['Слушаю'])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('starting a book marks it as being listened to, also without an account', async () => {
    loggedIn.value = false
    const w = await openPage('fs:a')
    await w.find('button.btn-primary').trigger('click')
    await flushPromises()
    expect(player.loadBook).toHaveBeenCalled()
    expect(lit(w)).toEqual(['Слушаю'])
  })

  it('without the server a book seen before still opens, a deleted one does not', async () => {
    api.getBook.mockResolvedValueOnce({ ...catalog, title: 'Кобзар' })
    await openPage('7')
    api.getBook.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await openPage('7')).find('h1').text()).toBe('Кобзар')
    expect(toast.error).not.toHaveBeenCalled()

    api.getBook.mockRejectedValueOnce(new ApiError(404, 'Book not found'))
    await openPage('7')
    expect(router.push).toHaveBeenCalledWith('/library')
    expect(toast.error).toHaveBeenCalledWith('Не найдено. Возможно, это уже удалили')
  })
})

describe('a finished book', () => {
  it('offers to start over, and follows the player that finished it', async () => {
    api.getBook.mockResolvedValueOnce({ ...meta, id: '7', mp3_count: 3, book_status: 'reading' })
    current.value = { id: '7' }
    place.value = { trackIndex: 2, seekPos: 50, finished: false }
    const w = await openPage('7')
    const play = w.get('button.btn-primary')
    expect(play.text()).toContain(i18n.global.t('book.continue'))

    place.value = { trackIndex: 2, seekPos: 90, finished: true }
    await flushPromises()
    expect(play.text()).toBe(i18n.global.t('player.startOver'))
    expect(w.getComponent({ name: 'BookActions' }).props('bookStatus')).toBe('done')
    await play.trigger('click')
    expect(player.togglePlay).toHaveBeenCalledTimes(1)
  })
})

describe('deleting a book', () => {
  it.each([
    ['in the player: it closes', '7', 1],
    ['another one plays on', '8', 0],
  ])('%s', async (_name, playing, closed) => {
    vi.stubGlobal('confirm', () => true)
    current.value = { id: playing }
    api.getBook.mockResolvedValueOnce({ ...meta, id: '7', is_owned: true })
    const w = await openPage('7')
    await w.get('[data-testid="edit-book"]').trigger('click')
    const remove = w.findAll('button').find((b) => b.text() === 'Удалить книгу')!
    await remove.trigger('click')
    await flushPromises()
    expect(toast.success).toHaveBeenCalled()
    expect(player.closePlayer).toHaveBeenCalledTimes(closed)
    vi.unstubAllGlobals()
  })
})

describe('correcting a device book: cover and chapters', () => {
  const tracks = [3, 1, 2].map((n, index) => ({ index, filename: `0${n}.mp3`, path: `lb:c/${index}`, duration: 60 }))
  const stored = () => JSON.parse(localStorage.getItem('leerio_local_books')!)[0]
  const edit = (w: Awaited<ReturnType<typeof openPage>>) => w.get('[data-testid="edit-book"]').trigger('click')

  async function pickCover(w: Awaited<ReturnType<typeof openPage>>) {
    const input = w.get('form input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], 'photo.jpg')] })
    await input.trigger('change')
    await flushPromises()
  }

  async function save(w: Awaited<ReturnType<typeof openPage>>) {
    await w.get('form').trigger('submit')
    await flushPromises()
    await flushPromises()
  }

  beforeEach(() => {
    i18n.global.locale.value = 'ru'
    localStorage.setItem('leerio_local_books', JSON.stringify([{ ...meta, id: 'lb:c', tracks }]))
  })

  it('chapters move with their files, and the player and the saved place follow', async () => {
    localStorage.setItem('leerio_pos_lb:c', JSON.stringify({ track_index: 0, position: 5 }))
    const w = await openPage('lb:c')
    await useLocalData().addBookmark('lb:c', { track: 0, time: 5, note: '', ts: '' })
    const { bookmarks, load } = useBookmarks(ref('lb:c'))
    await load()
    await edit(w)
    expect(w.findAll('[data-testid="chapter"]').map((c) => c.text())).toEqual(['1Глава 3', '2Глава 1', '3Глава 2'])
    await w.get('button[aria-label="Опустить «Глава 3»"]').trigger('click')
    await w.get('button[aria-label="Опустить «Глава 3»"]').trigger('click')
    await save(w)

    expect(stored().tracks.map((t: { filename: string; path: string }) => [t.filename, t.path])).toEqual([
      ['01.mp3', 'lb:c/1'],
      ['02.mp3', 'lb:c/2'],
      ['03.mp3', 'lb:c/0'],
    ])
    expect(JSON.parse(localStorage.getItem('leerio_pos_lb:c')!)).toMatchObject({ track_index: 2, position: 5 })
    expect(player.reorderTracks).toHaveBeenCalledWith('lb:c', [1, 2, 0])
    expect(bookmarks.value.map((b) => b.track)).toEqual([2])
    expect(w.find('form').exists()).toBe(false)
  })

  it.each([
    ['lb:c', () => stored()],
    ['fs:a', () => JSON.parse(localStorage.getItem('leerio_fs_books')!)['fs:a']],
  ])('%s: a cover can be put, seen and taken away', async (id, book) => {
    const w = await openPage(id)
    await edit(w)
    await pickCover(w)
    await save(w)
    expect(book().coverDataUrl).toBe('data:image/jpeg;base64,new')
    expect(w.get('img').attributes('src')).toBe('data:image/jpeg;base64,new')

    await edit(w)
    await w.get('button[aria-label="Убрать обложку"]').trigger('click')
    await save(w)
    expect(book().coverDataUrl).toBeUndefined()
    expect(w.find('img').exists()).toBe(false)
  })

  it('a full storage is said in plain words, and what was entered stays', async () => {
    const w = await openPage('lb:c')
    await edit(w)
    await pickCover(w)
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      await save(w)
    } finally {
      write.mockRestore()
    }
    expect(toast.error).toHaveBeenCalledWith('Не хватает места. Удалите книги и попробуйте снова')
    expect(w.get('form img').attributes('src')).toBe('data:image/jpeg;base64,new')
    expect(stored().coverDataUrl).toBeUndefined()
  })

  it('a book of the server has only its title and author here', async () => {
    api.getBook.mockResolvedValueOnce({ ...meta, id: 'ub:u1:slug' })
    const w = await openPage('ub:u1:slug')
    await edit(w)
    expect(w.find('form input[type="file"]').exists()).toBe(false)
    expect(w.find('[data-testid="chapter"]').exists()).toBe(false)
  })
})
