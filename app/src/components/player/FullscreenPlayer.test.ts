import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import i18n from '../../i18n'
import { installBackLayers } from '../../composables/useBackLayers'
import { useLocalData } from '../../composables/useLocalData'
import { usePlayer } from '../../composables/usePlayer'
import { useToast } from '../../composables/useToast'
import FullscreenPlayer from './FullscreenPlayer.vue'
import MiniPlayer from './MiniPlayer.vue'

vi.mock('idb-keyval', async () => await import('../../test/idbMemory'))
vi.mock('../../api', () => ({
  apiUrl: (path: string) => path,
  api: {},
  coverUrl: (id: string) => `/cover/${id}`,
  userBookCoverUrl: () => '',
}))

const cover = 'data:image/png;base64,own'
const book = {
  id: 'lb:1',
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
const player = usePlayer()
const page = { render: () => null }
const router = createRouter({
  history: createWebHistory(),
  routes: ['/', '/library', '/car', '/book/:id'].map((path) => ({ path, component: page })),
})
installBackLayers(router)

let w: VueWrapper
const settled = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve))
    await flushPromises()
  }
}
/** The phone layout comes after the two panels */
const phone = (testid: string) => {
  const all = w.findAll(`[data-testid="${testid}"]`)
  return all[all.length - 1]!
}
const back = async () => {
  history.back()
  await settled()
}

beforeEach(async () => {
  localStorage.clear()
  localStorage.setItem('leerio_local_books', JSON.stringify([{ ...book, tracks: [], coverDataUrl: cover }]))
  i18n.global.locale.value = 'ru'
  player.currentBook.value = book
  player.tracks.value = [0, 1].map((index) => ({ index, filename: `0${index + 1}.mp3`, path: '', duration: 60 }))
  player.currentTrackIndex.value = 1
  player.currentTime.value = 30
  player.duration.value = 60
  player.isLoading.value = false
  player.isPlayerVisible.value = true
  await router.push('/')
  await router.push('/library')
  w = mount(FullscreenPlayer, { global: { plugins: [i18n, router], stubs: { teleport: true, transition: true } } })
  player.openFullscreen()
  await settled()
})
afterEach(async () => {
  player.closePlayer()
  await settled()
  w.unmount()
})

describe('fullscreen player', () => {
  it('the phone names the chapter', async () => {
    player.tracks.value = ['Вступ.mp3', 'Реве та стогне.mp3'].map((filename, index) => ({
      index,
      filename,
      path: '',
      duration: 60,
    }))
    await settled()
    expect(phone('chapter-name').text()).toBe('Реве та стогне')
  })

  it('Back closes the bookmarks, the menu, the player, and only then the page', async () => {
    await w.get('[data-testid="open-bookmarks"]').trigger('click')
    await settled()
    await back()
    expect(w.find('[role="dialog"]').exists()).toBe(false)

    await w.get('[data-testid="sleep-button"]').trigger('click')
    await settled()
    await back()
    expect(w.find('.player-menu').exists()).toBe(false)
    expect(player.isFullscreen.value).toBe(true)

    await back()
    expect(player.isFullscreen.value).toBe(false)
    expect(location.pathname).toBe('/library')
    await back()
    expect(location.pathname).toBe('/')
  })

  it('from car mode Back returns to the page the player was opened on', async () => {
    await w.get('[data-testid="car-mode"]').trigger('click')
    await settled()
    expect(location.pathname).toBe('/car')
    await back()
    expect([location.pathname, player.isFullscreen.value]).toEqual(['/library', false])
    await back()
    expect(location.pathname).toBe('/')
  })

  it('opens without the menu and the bookmarks it was closed with', async () => {
    await w.get('[data-testid="open-bookmarks"]').trigger('click')
    player.closeFullscreen()
    await settled()
    player.openFullscreen()
    await settled()
    expect(w.find('[role="dialog"]').exists()).toBe(false)
  })

  it('changes the speed by small steps up to 3x, or picks a ready one', async () => {
    await w.get('[data-testid="speed-button"]').trigger('click')
    const button = (name: string) =>
      phone('speed-control')
        .findAll('button')
        .find((b) => [b.text(), b.attributes('aria-label')].includes(name))!
    await button('Быстрее').trigger('click')
    await button('Быстрее').trigger('click')
    expect(player.playbackRate.value).toBe(1.1)
    await button('Медленнее').trigger('click')
    expect(player.playbackRate.value).toBe(1.05)
    await button('3x').trigger('click')
    expect(player.playbackRate.value).toBe(3)
    expect(w.find('[data-testid="speed-control"]').exists()).toBe(false)
    await w.get('[data-testid="speed-button"]').trigger('click')
    expect(button('Быстрее').attributes('disabled')).toBeDefined()
    player.setPlaybackRate(1)
  })

  it('adds minutes only to a running timer', async () => {
    await w.get('[data-testid="sleep-button"]').trigger('click')
    expect(w.find('[data-testid="sleep-more"]').exists()).toBe(false)
    player.setSleepTimer(15)
    await settled()
    await w.get('[data-testid="sleep-more"]').trigger('click')
    expect(player.sleepTimer.value).toBe(20)
  })

  it('starts the book over, and brings the place back', async () => {
    await w.get('[data-testid="toggle-tracks"]').trigger('click')
    await phone('start-over').trigger('click')
    expect(player.currentTrackIndex.value).toBe(0)
    useToast()
      .toasts.value.find((toast) => toast.action)!
      .action!.run()
    expect(player.currentTrackIndex.value).toBe(1)
    await w.get('[data-testid="toggle-tracks"]').trigger('click')
  })

  it('several presses on the bookmark make one; deleted, the place can be marked again', async () => {
    const marks = async () => (await useLocalData().getBookmarks(book.id)).map((b) => [b.track, b.time])
    const press = async () => {
      void phone('add-bookmark').trigger('click')
      await phone('add-bookmark').trigger('click')
      await settled()
      await phone('add-bookmark').trigger('click')
      await settled()
    }
    await press()
    expect(await marks()).toEqual([[1, 30]])
    await w.get('[data-testid="open-bookmarks"]').trigger('click')
    await w.get('button[aria-label="Изменить закладку"]').trigger('click')
    const remove = w.findAll('button').find((b) => b.text() === 'Удалить')!
    await remove.trigger('click')
    await settled()
    expect(await marks()).toEqual([])
    await press()
    expect(await marks()).toEqual([[1, 30]])
  })

  it('a bookmark of another device opens its own chapter, and a missing one none', async () => {
    const local = useLocalData()
    const id = 'fs:Кобзар'
    for (const mark of await local.storedMarks()) await local.dropMark(mark)
    await local.addBookmark(id, { track: 1, filename: '01.mp3', time: 7, note: 'тут', ts: '' })
    await local.addBookmark(id, { track: 1, filename: '03.mp3', time: 9, note: '', ts: '' })
    player.currentBook.value = { ...book, id }
    player.currentTrackIndex.value = 1
    await settled()
    await w.get('[data-testid="open-bookmarks"]').trigger('click')
    const rows = w.findAll('[data-testid="bookmark"]')
    expect(rows.map((row) => row.text())).toEqual(['тутГлава 10:07', '«Глава 3» здесь нет0:09'])
    await rows[1]!.find('button').trigger('click')
    expect([player.currentTrackIndex.value, player.currentTime.value]).toEqual([1, 30])
    await rows[0]!.find('button').trigger('click')
    expect(player.currentTrackIndex.value).toBe(0)
  })

  it('a deleted bookmark comes back to its book when another one is open by then', async () => {
    const { toasts } = useToast()
    await phone('add-bookmark').trigger('click')
    await settled()
    await w.get('[data-testid="open-bookmarks"]').trigger('click')
    await w.get('button[aria-label="Изменить закладку"]').trigger('click')
    await w
      .findAll('button')
      .find((b) => b.text() === 'Удалить')!
      .trigger('click')
    await settled()
    expect(await useLocalData().getBookmarks(book.id)).toEqual([])
    player.currentBook.value = { ...book, id: 'lb:another' }
    toasts.value
      .filter(({ action }) => action)
      .pop()!
      .action!.run()
    await settled()
    expect((await useLocalData().getBookmarks(book.id)).map((b) => [b.track, b.time])).toEqual([[1, 30]])
    expect(await useLocalData().getBookmarks('lb:another')).toEqual([])
  })

  it('the button for sharing is labelled with one word', () => {
    expect(w.get('button[title]').attributes()).toMatchObject({ title: 'Поделиться', 'aria-label': 'Поделиться' })
  })

  it('a long author stays in the left panel', () => {
    const author = w.findAll('p span.truncate')
    expect(author.map((el) => el.element.parentElement!.classList.contains('flex'))).toEqual([true, true])
  })

  it("shows the book's own cover", () => {
    expect(w.findAll('img').map((img) => img.attributes('src'))).toEqual([cover, cover])
  })
})

describe('mini player', () => {
  const mini = () => mount(MiniPlayer, { global: { plugins: [i18n], stubs: { transition: true } } })

  it('closes the player', async () => {
    player.closeFullscreen()
    const m = mini()
    await m.get('button[aria-label="Закрыть плеер"]').trigger('click')
    expect(player.currentBook.value).toBe(null)
    expect(m.find('button').exists()).toBe(false)
  })

  it("shows the chapter's time until the length of the book is known", async () => {
    player.closeFullscreen()
    const m = mini()
    expect(m.text()).toContain('1:30 / 2:00')
    player.tracks.value[0]!.duration = 0
    await flushPromises()
    expect(m.text()).toContain('0:30 / 1:00')
  })
})
