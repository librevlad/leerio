import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import i18n from '../../i18n'
import type { Book } from '../../types'
import BookDownload from './BookDownload.vue'

const state = reactive({ running: false, part: null as { tracks: number; total: number } | null })
const dl = {
  isBookDownloading: () => state.running,
  downloadedPart: () => state.part,
  isBookDownloaded: () => !!state.part && state.part.tracks === state.part.total,
  bookDownloadProgress: () => ({ currentTrack: 1, totalTracks: 4, bytesDownloaded: 0, bytesTotal: 0 }),
  downloadBook: vi.fn(async () => true),
  cancelDownload: vi.fn(),
  deleteBook: vi.fn(async () => {}),
}
vi.mock('../../composables/useDownloads', () => ({ useDownloads: () => dl }))
const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('../../composables/useToast', () => ({ useToast: () => toast }))
const api = vi.hoisted(() => ({ getBookTracks: vi.fn() }))
vi.mock('../../api', () => ({ apiUrl: (path: string) => path, api }))

const open = () =>
  mount(BookDownload, { props: { book: { id: '7', title: 'Кобзар' } as Book }, global: { plugins: [i18n] } })
const press = async (w: ReturnType<typeof open>, label: string) => {
  await w
    .findAll('button')
    .find((b) => b.text() === label || b.attributes('aria-label') === label)!
    .trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
  Object.assign(state, { running: false, part: null })
  api.getBookTracks.mockResolvedValue({ tracks: [{ index: 0 }] })
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  )
})

describe('BookDownload', () => {
  it('downloads, shows how far it is, and can be cancelled', async () => {
    const w = open()
    await press(w, 'Скачать')
    expect(dl.downloadBook).toHaveBeenCalledWith(expect.objectContaining({ id: '7' }), [{ index: 0 }])
    expect(toast.error).not.toHaveBeenCalled()
    state.running = true
    await flushPromises()
    expect(w.text()).toContain('25%')
    await press(w, 'Отменить')
    expect(dl.cancelDownload).toHaveBeenCalledWith('7')
  })

  it('says that a download broke off and offers to continue', async () => {
    dl.downloadBook.mockResolvedValueOnce(false)
    const w = open()
    await press(w, 'Скачать')
    expect(toast.error).toHaveBeenCalledWith('Скачивание прервалось. Скачанные треки сохранены')
    state.part = { tracks: 2, total: 4 }
    await flushPromises()
    expect(w.text()).toContain('Скачано 2 из 4')
    await press(w, 'Докачать')
    expect(dl.downloadBook).toHaveBeenCalledTimes(2)
  })

  it('without a connection it says so instead of doing nothing', async () => {
    api.getBookTracks.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const w = open()
    await press(w, 'Скачать')
    expect(toast.error).toHaveBeenCalledWith('Нет связи с сервером Leerio. Проверьте интернет')
    expect(w.find('button').attributes('disabled')).toBeUndefined()
  })

  it('asks before the offline copy is removed', async () => {
    state.part = { tracks: 4, total: 4 }
    const w = open()
    expect(w.text()).toBe('Скачано')
    vi.mocked(confirm).mockReturnValueOnce(false)
    await press(w, 'Удалить загрузку')
    expect(dl.deleteBook).not.toHaveBeenCalled()
    await press(w, 'Удалить загрузку')
    expect(dl.deleteBook).toHaveBeenCalledWith('7')
  })
})
