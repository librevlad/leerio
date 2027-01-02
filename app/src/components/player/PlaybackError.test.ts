import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { Filesystem } from '@capacitor/filesystem'
import i18n from '../../i18n'
import { useFileScanner } from '../../composables/useFileScanner'
import { useFolderChanges } from '../../composables/useFolderChanges'
import { onChapterMissing, savedPosition, usePlayer } from '../../composables/usePlayer'
import { useLocalData } from '../../composables/useLocalData'
import { useToast } from '../../composables/useToast'
import CarModeView from '../../views/CarModeView.vue'
import MiniPlayer from './MiniPlayer.vue'
import type { Book } from '../../types'

vi.mock('idb-keyval', () => import('../../test/idbMemory'))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }) }))
vi.mock('../../api', () => ({
  apiUrl: (path: string) => path,
  api: {},
  coverUrl: () => '',
  userBookCoverUrl: () => '',
}))
vi.mock('@capacitor/core', async (original) => ({
  ...(await original<object>()),
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    isPluginAvailable: () => false,
    convertFileSrc: (path: string) => path,
  },
}))
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: {
    readdir: vi.fn(),
    stat: vi.fn(),
    getUri: vi.fn(),
    readFile: async () => Promise.reject(new Error('ENOENT')),
  },
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE', Data: 'DATA', Cache: 'CACHE' },
}))

const ID = 'fs:Кобзар'
const FOLDER = 'Audiobooks/Кобзар'
const player = usePlayer()
const scanner = useFileScanner()
const book = { id: ID, title: 'Кобзар', author: '', tags: [] } as unknown as Book
let changes: ReturnType<typeof useFolderChanges>

function folder(files: string[]) {
  vi.mocked(Filesystem.getUri).mockImplementation(async ({ path }) => {
    if (!files.some((name) => path === `${FOLDER}/${name}`)) throw new Error('ENOENT')
    return { uri: path }
  })
  vi.mocked(Filesystem.readdir).mockResolvedValue({
    files: files.map((name) => ({ name, type: 'file', size: 1 })),
  } as never)
  vi.mocked(Filesystem.stat).mockImplementation((async ({ path }: { path: string }) => {
    if (!files.some((name) => path === `${FOLDER}/${name}`)) throw new Error('ENOENT')
    return {}
  }) as never)
}

beforeEach(async () => {
  i18n.global.locale.value = 'ru'
  player.closePlayer()
  await flushPromises()
  localStorage.clear()
  const disk = (globalThis as { __idbMemory?: Map<string, Map<unknown, unknown>> }).__idbMemory
  disk?.forEach((store) => store.clear())
  const names = ['01.mp3', '02.mp3']
  const tracks = names.map((filename, index) => ({ index, filename, path: `${FOLDER}/${filename}`, duration: 60 }))
  scanner.saveFsBook({ id: ID, title: 'Кобзар', author: '', folderPath: FOLDER, tracks, sizeBytes: 2, addedAt: '' })
  folder(names)
  // As the app does
  mount(
    { setup: () => (onChapterMissing((changes = useFolderChanges()).takeNewFiles), () => null) },
    { global: { plugins: [i18n] } },
  )
})

describe('the chapter is not here, in the car', () => {
  const place = { track_index: 2, position: 40, filename: '03 Дорога.mp3', updated: '2026-12-26T09:00:00Z' }

  it('the screen says which one, once, and the file that came back is found', async () => {
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(place))
    const w = mount(CarModeView, { global: { plugins: [i18n] } })
    await player.loadBook(book, undefined, false)
    player.closeFullscreen()
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('«03 Дорога» здесь нет')
    expect(w.text()).not.toContain('01')
    const closed = w.findAll('button').filter((button) => button.attributes('disabled') !== undefined)
    expect(closed.map((button) => button.attributes('aria-label'))).toEqual([
      'Добавить закладку',
      'Предыдущий трек',
      'Назад 30 сек',
      'Вперёд 30 сек',
      'Следующий трек',
    ])
    expect(useToast().toasts.value).toEqual([])

    folder(['01.mp3', '02.mp3', '03 Дорога.mp3'])
    await w.get('[role="alert"] button').trigger('click')
    await vi.waitFor(() => expect(player.currentTrackIndex.value).toBe(2))
    expect(player.chapterMissing.value).toBe('')
    expect(player.tracks.value).toHaveLength(3)
    w.unmount()
  })

  it('the small player finds the file that came back as well', async () => {
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(place))
    await player.loadBook(book, undefined, false)
    player.closeFullscreen()
    const w = mount(MiniPlayer, { global: { plugins: [i18n] } })
    folder(['01.mp3', '02.mp3', '03 Дорога.mp3'])
    await w.get('button[aria-label="Повторить"]').trigger('click')
    await vi.waitFor(() => expect(player.currentTrackIndex.value).toBe(2))
    expect([player.chapterMissing.value, player.currentTime.value]).toEqual(['', 40])
    w.unmount()
  })

  it('the file has another name since the last scan: Retry of the small player finds it', async () => {
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify({ ...place, track_index: 1, filename: '02.mp3' }))
    folder(['01.mp3', '02 Річка.mp3'])
    await player.loadBook(book, undefined, false)
    player.closeFullscreen()
    await vi.waitFor(() => expect(player.playbackErrorText.value).toContain('здесь нет'))
    const w = mount(MiniPlayer, { global: { plugins: [i18n] } })
    await w.get('button[aria-label="Повторить"]').trigger('click')
    await vi.waitFor(() => expect(player.currentTrack.value?.filename).toBe('02 Річка.mp3'))
    await vi.waitFor(() => expect(player.audioError.value).toBe(false))
    expect([player.currentTrackIndex.value, player.currentTime.value]).toEqual([1, 40])
    w.unmount()
  })

  it('the file came before the book was opened: it opens at its place at once', async () => {
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(place))
    folder(['01.mp3', '02.mp3', '03 Дорога.mp3'])
    await player.loadBook(book, undefined, false)
    expect([player.chapterMissing.value, player.currentTrackIndex.value, player.currentTime.value]).toEqual(['', 2, 40])
    expect(savedPosition(ID)).toMatchObject({ trackIndex: 2, seekPos: 40 })
  })

  it('files are gone together with the one that came: the bookmark waits for its own, nothing is asked', async () => {
    const ask = vi.fn()
    vi.stubGlobal('confirm', ask)
    const mark = { id: 1, bookId: ID, track: 1, time: 5, note: '', ts: '' }
    await useLocalData().saveMark(mark)
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(place))
    folder(['01.mp3', '03 Дорога.mp3'])
    await player.loadBook(book, undefined, false)
    expect([player.chapterMissing.value, ask.mock.calls.length]).toEqual(['', 0])
    expect(await useLocalData().getBookmarks(ID)).toMatchObject([{ filename: '02.mp3' }])
    await useLocalData().dropMark(mark)
  })

  it('the place of another device is in a file that came in place of the former one: one tap opens it', async () => {
    const former = { track_index: 1, position: 50, filename: '02.mp3', updated: '2026-12-25T09:00:00Z' }
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(former))
    // Newer than the one this page knows
    await useLocalData().setPosition(ID, place)
    folder(['01.mp3', '03 Дорога.mp3'])
    await player.loadBook(book, undefined, false)
    expect([player.currentBook.value?.id, player.currentTrack.value?.filename]).toEqual([ID, '03 Дорога.mp3'])
    expect(player.currentTime.value).toBe(40)
  })

  it('other files came meanwhile: the list of the player is that of the folder', async () => {
    localStorage.setItem(`leerio_pos_${ID}`, JSON.stringify(place))
    await player.loadBook(book, undefined, false)
    folder(['00.mp3', '01.mp3', '02.mp3'])
    await changes.followFolder(ID)
    expect(player.chapterMissing.value).toBe('03 Дорога')
    expect(player.tracks.value.map((track) => track.filename)).toEqual(['00.mp3', '01.mp3', '02.mp3'])
  })

  it('a file deleted under the player is named the same way', async () => {
    const w = mount(CarModeView, { global: { plugins: [i18n] } })
    folder(['01.mp3'])
    await player.loadBook(book, 1, false)
    await flushPromises()
    const error = w.get('[role="alert"]')
    expect(error.text()).toContain('«Глава 2» здесь нет')
    expect(error.text()).toContain('Пропустить')
    w.unmount()
  })
})
