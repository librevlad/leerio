import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { reactive, ref } from 'vue'
import { useBookStatus } from '../composables/useBookStatus'
import { useBookmarks } from '../composables/useBookmarks'
import { useFileScanner } from '../composables/useFileScanner'
import { useUserBooks } from '../composables/useUserBooks'
import { exportLocalData, useLocalData } from '../composables/useLocalData'
import { syncRecords, useRecords } from '../composables/useRecords'
import i18n from '../i18n'
import { clearAll } from '../test/idbMemory'
import type { FsBookMeta } from '../types'
import { ApiError } from '../utils/apiError'
import BookDetailView from './BookDetailView.vue'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('../utils/cover', async (actual) => ({
  ...(await actual<typeof import('../utils/cover')>()),
  smallCover: vi.fn(async () => 'data:image/jpeg;base64,bmV3'),
}))
const route = vi.hoisted(() => ({ params: { id: '' } }))
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() }
/** Of a page that is open while the address changes */
let openRoute: typeof route | undefined
vi.mock('vue-router', () => ({ useRoute: () => openRoute ?? route, useRouter: () => router }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => false },
  registerPlugin: () => ({ addListener: vi.fn(async () => ({ remove: vi.fn() })) }),
}))
const readFile = vi.hoisted(() => vi.fn())
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: { readFile, stat: vi.fn(async () => Promise.reject(new Error('missing'))) },
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE', Data: 'DATA' },
}))
const loggedIn = ref(true)
const user = ref<{ plan: string } | null>(null)
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn, user }) }))
const player = vi.hoisted(() => ({
  renameBook: vi.fn(),
  loadBook: vi.fn(),
  closePlayer: vi.fn(),
  togglePlay: vi.fn(),
  reorderTracks: vi.fn(),
  returnToFormer: vi.fn(),
  followChapters: vi.fn(async () => []),
}))
const readChapters = vi.hoisted(() => vi.fn())
const current = ref<{ id: string } | null>(null)
const place = ref<{ trackIndex: number; seekPos: number; finished?: boolean } | null>(null)
const heard = ref(0)
const former = vi.hoisted(() => ({ value: null as { trackIndex: number; seekPos: number } | null }))
const forgetPlaceElsewhere = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../composables/usePlayer', () => ({
  usePlayer: () => ({
    ...player,
    currentBook: current,
    currentTrackIndex: ref(0),
    isPlaying: ref(false),
    isLoading: ref(false),
    lengthKnown: ref(true),
    overallProgress: heard,
  }),
  resumePosition: () => place.value,
  takeRemotePosition: async () => {},
  formerPosition: () => former.value,
  readChapters,
  forgetPlaceElsewhere,
}))

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const { server, api } = await vi.hoisted(async () => {
  const server = (await import('../test/server')).fakeServer()
  const mine = {
    getBook: vi.fn(),
    getUserBooks: vi.fn(),
    cloudSyncBook: vi.fn(),
    updateUserBook: vi.fn(),
    editUserBook: vi.fn(),
    updateOwnedBook: vi.fn(),
    deleteOwnedBook: vi.fn(),
  }
  return { server, api: { ...server.api, ...mine } }
})
vi.mock('../api', () => ({
  apiUrl: (path: string) => path,
  api,
  coverUrl: () => '',
  userBookCoverUrl: (slug: string) => `/cover/${slug}`,
  audioUrl: () => '',
}))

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
  readChapters.mockRejectedValue(new TypeError('Failed to fetch'))
  localStorage.setItem('leerio_fs_books', JSON.stringify({ 'fs:a': { ...meta, id: 'fs:a', folderPath: 'Books/a' } }))
  localStorage.setItem('leerio_local_books', JSON.stringify([{ ...meta, id: 'lb:b' }]))
})

describe('what the page says of a book', () => {
  const uploaded = { id: 'ub:me:a', title: 'Кобзар', author: 'Шевченко', category: 'My Books', progress: 0, tags: [] }

  it('names the reader', async () => {
    api.getBook.mockResolvedValue({ ...uploaded, reader: 'Богдан Ступка' })
    expect((await openPage('ub:me:a')).text()).toContain('Читает Богдан Ступка')
  })

  it('an author who reads their own book is named once', async () => {
    api.getBook.mockResolvedValue({ ...uploaded, reader: 'Шевченко' })
    expect((await openPage('ub:me:a')).text().match(/Шевченко/g)).toHaveLength(1)
  })

  it('own books are named in the language of the app', async () => {
    api.getBook.mockResolvedValue(uploaded)
    const text = (await openPage('ub:me:a')).text()
    expect(text).toContain('Мои книги')
    expect(text).not.toContain('My Books')
  })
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
    expect(api.updateUserBook).toHaveBeenCalledWith('ub:u1:slug', { title: 'A', author: 'B', reader: '' })
    api.getBook.mockResolvedValueOnce({ ...meta, id: '7', is_owned: true })
    const w = await openPage('7')
    await w.get('[data-testid="edit-book"]').trigger('click')
    expect(w.find('form input[type="file"]').exists()).toBe(false)
    await w.get('input[name="reader"]').setValue('Чтец')
    await correct(w, 'A', 'B')
    expect(api.updateOwnedBook).toHaveBeenCalledWith('7', { title: 'A', author: 'B', reader: 'Чтец' })
    expect(w.text()).toContain('Читает Чтец')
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
    expect(server.data.statuses).toEqual({ '7': 'want_to_read' })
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
    expect(api.writeRecords.mock.calls.length > 0).toBe(signedIn && id.startsWith('fs:'))

    await phoneButton(w, 'На паузе')!.trigger('click')
    await flushPromises()
    expect(lit(w)).toEqual([])
  })

  it('a status the server did not take stays lit: the next sync sends it', async () => {
    api.getBook.mockResolvedValueOnce(catalog)
    api.writeRecords.mockRejectedValueOnce(new TypeError('Failed to fetch'))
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
    expect(router.replace).toHaveBeenCalledWith('/library')
    expect(toast.error).toHaveBeenCalledWith('Не найдено. Возможно, это уже удалили')
  })
})

describe('the status follows listening', () => {
  const open = async (book_status?: string) => {
    api.getBook.mockResolvedValueOnce({ ...meta, id: '7', mp3_count: 3, book_status })
    return openPage('7')
  }
  const shown = (w: Awaited<ReturnType<typeof open>>) => w.getComponent({ name: 'BookActions' }).props('bookStatus')

  it.each([undefined, 'want_to_read', 'paused', 'rejected'])('%s: playing makes it "listening"', async (status) => {
    const w = await open(status)
    await w.get('button.btn-primary').trigger('click')
    await flushPromises()
    expect(shown(w)).toBe('reading')
  })

  it('a chapter begun by a tap as well', async () => {
    const w = await open('paused')
    w.getComponent({ name: 'BookChapters' }).vm.$emit('listen')
    await flushPromises()
    expect(shown(w)).toBe('reading')
  })

  it('a part of a finished book heard again: it stays finished', async () => {
    const w = await open('done')
    w.getComponent({ name: 'BookChapters' }).vm.$emit('listen')
    await flushPromises()
    expect(shown(w)).toBe('done')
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

it('started over with its page open, a finished book goes from the start', async () => {
  api.getBook.mockResolvedValueOnce({ ...meta, id: '7', mp3_count: 3, progress: 100, book_status: 'done' })
  current.value = { id: '7' }
  place.value = { trackIndex: 2, seekPos: 90, finished: true }
  heard.value = 99.4
  const w = await openPage('7')
  expect(w.text()).toContain('100%')
  await useBookStatus().saveStatus('7', 'reading')
  place.value = { trackIndex: 0, seekPos: 5 }
  heard.value = 0.1
  await flushPromises()
  expect(w.text()).not.toContain('%')
  heard.value = 12.3
  await flushPromises()
  expect(w.text()).toContain('12%')
  current.value = null
  await flushPromises()
  expect(w.text()).toContain('12%')
})

it('the place that gave way to another one is a tap away', async () => {
  api.getBook.mockResolvedValue({ ...meta, id: '7', mp3_count: 5 })
  expect((await openPage('7')).find('[data-testid="former-place"]').exists()).toBe(false)
  former.value = { trackIndex: 2, seekPos: 1233 }
  const back = (await openPage('7')).get('[data-testid="former-place"]')
  expect(back.text()).toBe('Вернуться · Трек 3 из 5 · 20:33')
  await back.trigger('click')
  expect(player.returnToFormer).toHaveBeenCalledWith(expect.objectContaining({ id: '7' }))
  former.value = null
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

describe('deleting a book of the device', () => {
  it.each(['lb:b', 'fs:a'])('%s: everything kept about it goes, its quotes stay as text', async (id) => {
    const local = useLocalData()
    const records = useRecords()
    vi.stubGlobal('confirm', () => true)
    await local.setRecord('statuses', id, 'reading')
    await local.setProgress(id, 40)
    await local.setPosition(id, { track_index: 1, position: 5 })
    await local.addBookmark(id, { track: 0, time: 1, note: '', ts: '' })
    await records.saveBookRecord('notes', id, 'Думка')
    await records.saveBookRecord('tags', id, ['дорога'])
    await records.saveBookRecord('ratings', id, 5)
    await records.addQuote({ text: 'Реве', book: 'Кобзар', author: '', ts: '', bookId: id })
    await records.addCollection('Зима', [id, '7'])
    localStorage.setItem(`leerio_pos_${id}`, '{}')
    localStorage.setItem(`leerio_book_rate_${id}`, '1.5')
    localStorage.setItem('leerio_last_played', JSON.stringify({ id }))

    const w = await openPage(id)
    await w.get('[data-testid="edit-book"]').trigger('click')
    await w
      .findAll('button')
      .find((b) => b.text() === 'Удалить книгу')!
      .trigger('click')
    await flushPromises()
    vi.unstubAllGlobals()

    expect(router.replace).toHaveBeenCalledWith('/my-library')
    expect(
      Object.keys(localStorage).filter((key) => localStorage.getItem(key)!.includes(id) || key.includes(id)),
    ).toEqual([])
    const { quotes, collections, ...rest } = await exportLocalData()
    expect(JSON.stringify(rest)).not.toContain(id)
    expect(quotes).toMatchObject([[expect.anything(), { text: 'Реве', book: 'Кобзар' }]])
    expect(JSON.stringify(quotes)).not.toContain(id)
    expect(collections).toMatchObject([[expect.anything(), { name: 'Зима', books: ['7'] }]])
    // What the account has of a folder goes as well
    expect(forgetPlaceElsewhere.mock.calls).toEqual(id === 'fs:a' ? [[id]] : [])
    expect(JSON.stringify(server.data)).not.toContain(id)
    await syncRecords()
    expect(JSON.stringify([server.data, (await exportLocalData()).bookmarks])).not.toContain(id)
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
    expect(player.reorderTracks).toHaveBeenCalledWith('lb:c', [1, 2, 0], stored().tracks)
    expect(bookmarks.value.map((b) => b.track)).toEqual([2])
    expect(w.find('form').exists()).toBe(false)
  })

  const item = (w: Awaited<ReturnType<typeof openPage>>, label: string) => w.get(`button[aria-label="${label}"]`)
  const chapterNames = (w: Awaited<ReturnType<typeof openPage>>) =>
    w.findAll('[data-testid="chapter"]').map((c) => c.text())

  it('a chapter is renamed, another one removed after a question, new ones added', async () => {
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const w = await openPage('lb:c')
    await edit(w)
    await item(w, 'Изменить: Глава 1').trigger('click')
    await w.get('input[aria-label="Название главы"]').setValue('Пролог')
    await item(w, 'Готово').trigger('click')
    expect(chapterNames(w)).toEqual(['1Глава 3', '2Пролог', '3Глава 2'])

    await item(w, 'Изменить: Глава 3').trigger('click')
    await item(w, 'Удалить главу «Глава 3»').trigger('click')
    expect(ask).toHaveBeenCalledWith('Удалить главу «Глава 3» вместе с её закладками?')
    expect(chapterNames(w)).toHaveLength(3)
    ask.mockReturnValue(true)
    await item(w, 'Удалить главу «Глава 3»').trigger('click')
    expect(chapterNames(w)).toEqual(['1Пролог', '2Глава 2'])

    const input = w.get('input[name="chapters"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], '5.mp3'), new File(['x'], '4.mp3')] })
    await input.trigger('change')
    expect(chapterNames(w)).toEqual(['1Пролог', '2Глава 2', '3Глава 4', '4Глава 5'])
    vi.unstubAllGlobals()
  })

  it('the chapter that plays is removed: the player closes first', async () => {
    vi.stubGlobal('confirm', () => true)
    current.value = { id: 'lb:c' }
    const w = await openPage('lb:c')
    await edit(w)
    await item(w, 'Изменить: Глава 3').trigger('click')
    await item(w, 'Удалить главу «Глава 3»').trigger('click')
    await save(w)
    expect(player.closePlayer).toHaveBeenCalledTimes(1)
    expect(stored().tracks.map((t: { filename: string }) => t.filename)).toEqual(['01.mp3', '02.mp3'])
    vi.unstubAllGlobals()
  })

  it("chapters of a folder are only renamed: their files and order are the listener's own", async () => {
    const folder = { ...meta, id: 'fs:a', folderPath: 'Books/a', tracks: tracks.map((t) => ({ ...t })) }
    localStorage.setItem('leerio_fs_books', JSON.stringify({ 'fs:a': folder }))
    useFileScanner().fsBooks.value['fs:a'] = folder as FsBookMeta
    const w = await openPage('fs:a')
    await edit(w)
    expect(w.find('button[aria-label^="Опустить"]').exists()).toBe(false)
    expect(w.find('input[name="chapters"]').exists()).toBe(false)
    await item(w, 'Изменить: Глава 1').trigger('click')
    expect(w.find('button[aria-label^="Удалить главу"]').exists()).toBe(false)
    await w.get('input[aria-label="Название главы"]').setValue('Пролог')
    await save(w)
    const book = JSON.parse(localStorage.getItem('leerio_fs_books')!)['fs:a']
    expect(book.tracks[1]).toMatchObject({ filename: 'Пролог.mp3', path: 'lb:c/1' })
  })

  it('a tap outside: unsaved changes are asked about, without them the dialog just closes', async () => {
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const w = await openPage('lb:c')
    const open = () => w.find('[role="dialog"]').exists()
    await edit(w)
    w.get('[role="dialog"]').element.parentElement!.click()
    await flushPromises()
    expect([ask.mock.calls.length, open()]).toEqual([0, false])

    await edit(w)
    await w.get('input[name="title"]').setValue('Нова')
    w.get('[role="dialog"]').element.parentElement!.click()
    await flushPromises()
    expect(ask).toHaveBeenCalledWith('Закрыть без сохранения?')
    expect((w.get('input[name="title"]').element as HTMLInputElement).value).toBe('Нова')
    ask.mockReturnValue(true)
    w.get('[role="dialog"]').element.parentElement!.click()
    await flushPromises()
    expect(open()).toBe(false)
    vi.unstubAllGlobals()
  })

  it.each([
    ['lb:c', () => stored()],
    ['fs:a', () => JSON.parse(localStorage.getItem('leerio_fs_books')!)['fs:a']],
  ])('%s: a cover can be put, seen and taken away', async (id, book) => {
    const w = await openPage(id)
    await edit(w)
    await pickCover(w)
    await save(w)
    expect(book().coverDataUrl).toBe('data:image/jpeg;base64,bmV3')
    expect(w.get('img').attributes('src')).toBe('data:image/jpeg;base64,bmV3')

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
    expect(w.get('form img').attributes('src')).toBe('data:image/jpeg;base64,bmV3')
    expect(stored().coverDataUrl).toBeUndefined()
  })

  const ID = 'ub:u1:slug'
  const uploaded = { ...meta, id: ID, title: 'Кобзар', reader: 'Чтец', has_cover: true, mp3_count: 3 }
  const ofServer = tracks.map((track) => ({ ...track, path: `0${track.index + 1}. ${track.filename}` }))
  async function openUploaded() {
    api.getBook.mockResolvedValueOnce(uploaded)
    readChapters.mockResolvedValue(ofServer)
    const w = await openPage(ID)
    await edit(w)
    await flushPromises()
    return w
  }
  const sent = () => {
    const form = api.editUserBook.mock.calls[0]![1] as FormData
    const { changes, ...rest } = Object.fromEntries(form)
    return { ...rest, changes: changes && (JSON.parse(changes as string) as unknown), files: form.getAll('files') }
  }

  it('a book of the server: everything that was changed is sent at once', async () => {
    vi.stubGlobal('confirm', () => true)
    const w = await openUploaded()
    expect(chapterNames(w)).toEqual(['1Глава 3', '2Глава 1', '3Глава 2'])
    await item(w, 'Опустить «Глава 1»').trigger('click')
    await item(w, 'Изменить: Глава 2').trigger('click')
    await w.get('input[aria-label="Название главы"]').setValue('Пролог')
    await item(w, 'Готово').trigger('click')
    await item(w, 'Изменить: Глава 3').trigger('click')
    await item(w, 'Удалить главу «Глава 3»').trigger('click')
    const added = new File(['x'], '4.mp3')
    const input = w.get('input[name="chapters"]')
    Object.defineProperty(input.element, 'files', { value: [added] })
    await input.trigger('change')
    await w.get('input[name="reader"]').setValue(' Инший ')
    await pickCover(w)
    const now = [{ path: 'new' }]
    api.editUserBook.mockResolvedValueOnce({ tracks: now })
    await save(w)
    vi.unstubAllGlobals()

    expect(api.editUserBook.mock.calls[0]![0]).toBe(ID)
    expect(sent()).toMatchObject({ title: 'Кобзар', author: '', reader: 'Инший', files: [added] })
    expect(sent().changes).toEqual({
      chapters: [
        { path: '03. 02.mp3', filename: 'Пролог.mp3' },
        { path: '02. 01.mp3', filename: '01.mp3' },
        { upload: 0, filename: '4.mp3' },
      ],
      removed: ['01. 03.mp3'],
    })
    expect(player.followChapters).toHaveBeenCalledWith(ID, now)
    expect(w.find('form').exists()).toBe(false)
    expect(w.text()).toContain('Читает Инший')
    expect(w.get('img').attributes('src')).toMatch(/^\/cover\/slug\?changed=\d+$/)
  })

  it('a book of the server: the cover is taken away, the chapters are not touched', async () => {
    const w = await openUploaded()
    expect(w.get('form img').attributes('src')).toMatch(/^\/cover\/slug/)
    await item(w, 'Убрать обложку').trigger('click')
    api.editUserBook.mockResolvedValueOnce({ tracks: ofServer })
    await save(w)
    expect(sent()).toMatchObject({ no_cover: 'true', changes: undefined, files: [] })
    expect(w.find('img').exists()).toBe(false)
  })

  it('a book of the server: what was changed meanwhile on another device is said, and nothing is lost', async () => {
    const w = await openUploaded()
    await item(w, 'Опустить «Глава 1»').trigger('click')
    api.editUserBook.mockRejectedValueOnce(new ApiError(409, 'changed'))
    await save(w)
    expect(toast.error).toHaveBeenCalledWith('Главы уже изменены. Откройте «Изменить» ещё раз')
    expect(chapterNames(w)).toEqual(['1Глава 3', '2Глава 2', '3Глава 1'])
    expect(player.followChapters).not.toHaveBeenCalled()
  })

  it('a book of the server: what plays goes on when its chapter was not deleted after all', async () => {
    vi.stubGlobal('confirm', () => true)
    current.value = { id: ID }
    const w = await openUploaded()
    await item(w, 'Изменить: Глава 3').trigger('click')
    await item(w, 'Удалить главу «Глава 3»').trigger('click')
    api.editUserBook.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await save(w)
    vi.unstubAllGlobals()
    expect(toast.error).toHaveBeenCalled()
    expect(player.closePlayer).not.toHaveBeenCalled()
  })

  it('a book of the server: a file the server does not take is not added', async () => {
    const w = await openUploaded()
    const input = w.get('input[name="chapters"]')
    const files = ['4.aac', '5.mp3'].map((name) => new File(['x'], name, { type: 'audio/aac' }))
    Object.defineProperty(input.element, 'files', { value: files })
    await input.trigger('change')
    expect(chapterNames(w)).toEqual(['1Глава 3', '2Глава 1', '3Глава 2', '4Глава 5'])
  })

  it('a book of the server: another one is open by the time it is saved', async () => {
    openRoute = reactive({ params: { id: ID } })
    try {
      const w = await openUploaded()
      await item(w, 'Убрать обложку').trigger('click')
      let saved = (_: unknown) => {}
      api.editUserBook.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)))
      await save(w)
      await phoneButton(w, 'Отмена')!.trigger('click')
      openRoute.params.id = 'lb:c'
      await flushPromises()
      await edit(w)
      saved({ tracks: ofServer })
      await flushPromises()
      expect(w.get('h1').text()).toBe('track 01')
      expect(document.title).toBe('track 01 — Leerio')
      expect(w.find('form').exists()).toBe(true)
    } finally {
      openRoute = undefined
    }
  })

  it('a book of the server: without its chapters the rest can still be changed', async () => {
    api.getBook.mockResolvedValueOnce(uploaded)
    const w = await openPage(ID)
    await edit(w)
    await flushPromises()
    expect(w.find('[data-testid="chapter"]').exists()).toBe(false)
    await w.get('input[name="reader"]').setValue('')
    await save(w)
    expect(api.updateUserBook).toHaveBeenCalledWith(ID, { title: 'Кобзар', author: '', reader: '' })
  })
})

describe('the copy of a folder on the server', () => {
  const copy = { id: 'ub:me:kobzar', title: 'Кобзар', author: 'Шевченко', source: 'cloud-sync', mp3_count: 1 }
  const track = { index: 0, filename: '01.mp3', path: 'Audiobooks/a/01.mp3', duration: 0 }
  const stored = () => JSON.parse(localStorage.getItem('leerio_fs_books')!)['fs:a'] as FsBookMeta

  async function openFolder(changes: Partial<FsBookMeta>) {
    const folder = { ...meta, ...copy, id: 'fs:a', folderPath: 'Audiobooks/a', tracks: [track], ...changes }
    useFileScanner().fsBooks.value = { 'fs:a': folder as unknown as FsBookMeta }
    localStorage.setItem('leerio_fs_books', JSON.stringify(useFileScanner().fsBooks.value))
    const w = await openPage('fs:a')
    await flushPromises()
    return { w, said: () => [w.text().includes('В облаке'), !!phoneButton(w, 'Загрузить в облако')] }
  }
  const IN_CLOUD = [true, false]
  const CAN_SEND = [false, true]
  const NOT_KNOWN = [false, false]

  beforeEach(() => {
    const { userBooks, loaded } = useUserBooks()
    userBooks.value = []
    loaded.value = false
    user.value = { plan: 'premium' }
    api.getUserBooks.mockResolvedValue([copy])
  })

  it.each([
    ['it is there', { cloudId: copy.id }, [copy], IN_CLOUD],
    ['it was deleted there', { cloudId: copy.id }, [], CAN_SEND],
    ['sent before its id was kept', { synced: true }, [copy], IN_CLOUD],
    ['sent before its id was kept, deleted there', { synced: true }, [], CAN_SEND],
    ['sent before its id was kept, another book there', { synced: true }, [{ ...copy, mp3_count: 9 }], CAN_SEND],
    ['uploaded by hand under the same name', { synced: true }, [{ ...copy, source: 'upload' }], CAN_SEND],
    ['never sent', {}, [copy], CAN_SEND],
  ])('%s', async (_name, changes, books, expected) => {
    api.getUserBooks.mockResolvedValue(books)
    const { said } = await openFolder(changes)
    expect(said()).toEqual(expected)
    expect(stored().cloudId).toBe(expected === IN_CLOUD ? copy.id : 'cloudId' in changes ? changes.cloudId : undefined)
  })

  it('without the server nothing is claimed of a book that was sent', async () => {
    api.getUserBooks.mockRejectedValue(new TypeError('Failed to fetch'))
    expect((await openFolder({ cloudId: copy.id })).said()).toEqual(NOT_KNOWN)
    expect((await openFolder({ synced: true })).said()).toEqual(NOT_KNOWN)
    expect((await openFolder({})).said()).toEqual(CAN_SEND)
  })

  it('a book deleted there is sent again, and the new copy is the one kept', async () => {
    api.getUserBooks.mockResolvedValue([])
    api.cloudSyncBook.mockResolvedValueOnce({ ...copy, id: 'ub:me:kobzar-2' })
    readFile.mockResolvedValue({ data: btoa('sound') })
    const { w, said } = await openFolder({ cloudId: copy.id })
    await phoneButton(w, 'Загрузить в облако')!.trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith('Книга загружена в облако'))
    expect(said()).toEqual(IN_CLOUD)
    expect(stored().cloudId).toBe('ub:me:kobzar-2')
  })

  it('the server took the book and its answer was lost: it is not sent twice', async () => {
    api.getUserBooks.mockResolvedValue([])
    readFile.mockResolvedValue({ data: btoa('sound') })
    const { w, said } = await openFolder({})
    api.cloudSyncBook.mockImplementationOnce(async () => {
      api.getUserBooks.mockResolvedValue([copy])
      throw new TypeError('Failed to fetch')
    })
    await phoneButton(w, 'Загрузить в облако')!.trigger('click')
    await vi.waitFor(() => expect(said()).toEqual(IN_CLOUD))
    expect(stored().cloudId).toBe(copy.id)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a book of the same name that was there before is not taken for the copy', async () => {
    readFile.mockResolvedValue({ data: btoa('sound') })
    const { w, said } = await openFolder({})
    api.cloudSyncBook.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await phoneButton(w, 'Загрузить в облако')!.trigger('click')
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(said()).toEqual(CAN_SEND)
    expect((await openFolder(stored())).said()).toEqual(CAN_SEND)
  })

  it('the server refused the book: one of the same name that comes later is not its copy', async () => {
    api.getUserBooks.mockResolvedValue([])
    readFile.mockResolvedValue({ data: btoa('sound') })
    const { w } = await openFolder({})
    api.cloudSyncBook.mockRejectedValueOnce(new ApiError(403, 'premium_required'))
    await phoneButton(w, 'Загрузить в облако')!.trigger('click')
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
    api.getUserBooks.mockResolvedValue([copy])
    expect((await openFolder(stored())).said()).toEqual(CAN_SEND)
  })

  it('the app was closed before the answer: the copy is known again', async () => {
    api.getUserBooks.mockResolvedValue([])
    readFile.mockResolvedValue({ data: btoa('sound') })
    const { w } = await openFolder({ cloudId: 'ub:me:deleted' })
    api.cloudSyncBook.mockReturnValueOnce(new Promise(() => {}))
    await phoneButton(w, 'Загрузить в облако')!.trigger('click')
    await vi.waitFor(() => expect(api.cloudSyncBook).toHaveBeenCalled())
    api.getUserBooks.mockResolvedValue([copy])
    expect((await openFolder(stored())).said()).toEqual(IN_CLOUD)
  })
})
