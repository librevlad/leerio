import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import BookDetailView from './BookDetailView.vue'

const route = vi.hoisted(() => ({ params: { id: '' } }))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => false },
  registerPlugin: () => ({ addListener: vi.fn(async () => ({ remove: vi.fn() })) }),
}))
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(true), user: ref(null) }) }))
const player = vi.hoisted(() => ({ renameBook: vi.fn(), closePlayer: vi.fn(), togglePlay: vi.fn() }))
const current = ref<{ id: string } | null>(null)
const place = ref<{ trackIndex: number; seekPos: number; finished?: boolean } | null>(null)
vi.mock('../composables/usePlayer', () => ({
  usePlayer: () => ({ ...player, currentBook: current, isPlaying: ref(false) }),
  resumePosition: () => place.value,
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const api = vi.hoisted(() => ({
  getBook: vi.fn(),
  updateUserBook: vi.fn(),
  updateOwnedBook: vi.fn(),
  deleteOwnedBook: vi.fn(),
}))
vi.mock('../api', () => ({ api, coverUrl: () => '' }))

const meta = { title: 'track 01', author: '', tracks: [], addedAt: '' }

async function openPage(id: string) {
  route.params.id = id
  const w = mount(BookDetailView, {
    global: {
      plugins: [i18n],
      stubs: { RouterLink: RouterLinkStub, BookActions: true, BookChapters: true, PaywallModal: true, teleport: true },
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
  vi.clearAllMocks()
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
    const remove = w.findAll('button').find((b) => b.text() === i18n.global.t('book.delete'))!
    await remove.trigger('click')
    await flushPromises()
    expect(toast.success).toHaveBeenCalled()
    expect(player.closePlayer).toHaveBeenCalledTimes(closed)
    vi.unstubAllGlobals()
  })
})
