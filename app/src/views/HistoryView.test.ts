import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import i18n from '../i18n'
import HistoryView from './HistoryView.vue'

const api = vi.hoisted(() => ({ getHistory: vi.fn() }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api, coverUrl: () => '' }))

async function open() {
  const w = mount(HistoryView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub }, directives: { ripple: {} } },
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  api.getHistory.mockReset().mockResolvedValue([{ ts: '2026-03-08T15:05:00', action: 'done', book: 'Кобзар' }])
})

describe('History', () => {
  it.each([
    ['ru', '8 марта 2026', '15:05'],
    ['uk', '8 березня 2026', '15:05'],
    ['en', 'March 8, 2026', '03:05'],
  ] as const)('%s: dates speak the language of the app', async (locale, date, time) => {
    i18n.global.locale.value = locale
    const text = (await open()).text()
    expect(text).toContain(date)
    expect(text).toContain(time)
  })

  it('a failure is not an empty history', async () => {
    i18n.global.locale.value = 'ru'
    api.getHistory.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const w = await open()
    expect(w.text()).toContain('Нет связи с сервером Leerio')
    expect(w.text()).not.toContain('История пуста')
    await w
      .findAll('button')
      .find((b) => b.text() === 'Повторить')!
      .trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Кобзар')
  })
})
