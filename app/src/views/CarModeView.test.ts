import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import i18n from '../i18n'
import { useLocalData } from '../composables/useLocalData'
import { usePlayer } from '../composables/usePlayer'
import CarModeView from './CarModeView.vue'

vi.mock('idb-keyval', async () => await import('../test/idbMemory'))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }) }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api: {}, coverUrl: () => '', userBookCoverUrl: () => '' }))

const player = usePlayer()
let id = 0
const bookmarks = async () => (await useLocalData().getBookmarks(`lb:${id}`)).map((b) => [b.track, b.time])

async function open() {
  i18n.global.locale.value = 'ru'
  const w = mount(CarModeView, { global: { plugins: [i18n] } })
  await flushPromises()
  const press = async (name: string) => {
    await w.get(`button[aria-label="${name}"]`).trigger('click')
    await flushPromises()
  }
  return { w, press }
}

beforeEach(() => {
  player.closePlayer()
  player.currentBook.value = {
    id: `lb:${++id}`,
    title: 'Кобзар',
    author: '',
    folder: '',
    category: '',
    reader: '',
    path: '',
    progress: 0,
    tags: [],
    note: '',
  }
  player.tracks.value = [0, 1, 2].map((index) => ({ index, filename: `0${index + 1}.mp3`, path: '', duration: 60 }))
  player.currentTrackIndex.value = 1
  player.currentTime.value = 2
})

describe('car mode', () => {
  it('a bookmark is confirmed; a second press at the same spot makes no copy', async () => {
    const { w, press } = await open()
    await press('Добавить закладку')
    expect(w.text()).toContain('Закладка добавлена')
    player.currentTime.value = 4
    await press('Добавить закладку')
    expect(await bookmarks()).toEqual([[1, 2]])

    player.currentTime.value = 30
    await press('Добавить закладку')
    expect(await bookmarks()).toEqual([
      [1, 2],
      [1, 30],
    ])
  })

  it('a second press before the first is saved makes no copy', async () => {
    const { w } = await open()
    const button = w.get('button[aria-label="Добавить закладку"]')
    void button.trigger('click')
    void button.trigger('click')
    await flushPromises()
    expect(await bookmarks()).toEqual([[1, 2]])
  })

  it('goes to the next and the previous chapter', async () => {
    const { w, press } = await open()
    await press('Следующий трек')
    expect(player.currentTrackIndex.value).toBe(2)
    expect(w.text()).toContain('Глава 3')
    player.currentTime.value = 0
    await press('Предыдущий трек')
    expect(player.currentTrackIndex.value).toBe(1)
  })
})
