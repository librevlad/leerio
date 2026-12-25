import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import i18n from '../i18n'
import HistoryView from './HistoryView.vue'

const api = vi.hoisted(() => ({ getHistory: vi.fn(), deleteHistoryEntry: vi.fn(), clearHistory: vi.fn() }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api, coverUrl: () => '' }))

async function open() {
  const w = mount(HistoryView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub }, directives: { ripple: {} } },
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  api.getHistory.mockReset().mockResolvedValue([
    { id: 5, ts: '2026-03-08T15:05:00', action: 'done', action_label: 'Прослушано', book: 'Кобзар' },
    { id: 4, ts: '2026-03-08T14:05:00', action: 'listen', action_label: 'Слушаю', book: 'Вий' },
  ])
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

  it('what happened is named in the language of the app', async () => {
    i18n.global.locale.value = 'en'
    expect((await open()).findAll('[data-testid="history-entry"]')[0]!.text()).toContain(
      i18n.global.t('history.filterDone'),
    )
  })

  it('an entry is deleted by itself, the whole history after a question', async () => {
    i18n.global.locale.value = 'ru'
    api.deleteHistoryEntry.mockResolvedValue({ ok: true })
    api.clearHistory.mockResolvedValue({ ok: true })
    const w = await open()
    await w.get('button[aria-label="Удалить"]').trigger('click')
    await flushPromises()
    expect(api.deleteHistoryEntry).toHaveBeenCalledWith(5)
    expect(w.text()).not.toContain('Кобзар')

    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const clear = w.findAll('button').find((b) => b.text() === 'Очистить')!
    await clear.trigger('click')
    expect(api.clearHistory).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    await clear.trigger('click')
    await flushPromises()
    vi.unstubAllGlobals()
    expect(w.text()).toContain('История пуста')
  })
})
