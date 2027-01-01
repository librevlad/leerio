import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { Filesystem } from '@capacitor/filesystem'
import i18n from '../../i18n'
import { useFileScanner } from '../../composables/useFileScanner'
import { usePlayer } from '../../composables/usePlayer'
import { useToast } from '../../composables/useToast'
import CarModeView from '../../views/CarModeView.vue'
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

beforeEach(() => {
  i18n.global.locale.value = 'ru'
  localStorage.clear()
  player.closePlayer()
  const names = ['01.mp3', '02.mp3']
  const tracks = names.map((filename, index) => ({ index, filename, path: `${FOLDER}/${filename}`, duration: 60 }))
  scanner.saveFsBook({ id: ID, title: 'Кобзар', author: '', folderPath: FOLDER, tracks, sizeBytes: 2, addedAt: '' })
  folder(names)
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
    expect(useToast().toasts.value).toEqual([])

    folder(['01.mp3', '02.mp3', '03 Дорога.mp3'])
    await w.get('[role="alert"] button').trigger('click')
    await vi.waitFor(() => expect(player.currentTrackIndex.value).toBe(2))
    expect(player.chapterMissing.value).toBe('')
    expect(player.tracks.value).toHaveLength(3)
    w.unmount()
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
