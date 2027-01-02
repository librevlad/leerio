import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { useToast } from '../composables/useToast'
import HistoryView from './HistoryView.vue'

const api = vi.hoisted(() => ({
  getHistory: vi.fn(),
  getHistoryActions: vi.fn(),
  deleteHistoryEntry: vi.fn(),
  restoreHistoryEntry: vi.fn(),
  clearHistory: vi.fn(),
}))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api, coverUrl: () => '' }))

const isLoggedIn = ref(true)
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn }) }))
const isOnline = ref(true)
vi.mock('../composables/useNetwork', () => ({ useNetwork: () => ({ isOnline }), onReconnect: vi.fn() }))
const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

async function open() {
  const w = mount(HistoryView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub }, directives: { ripple: {} } },
  })
  await flushPromises()
  return w
}

afterEach(() => vi.unstubAllEnvs())
beforeEach(() => {
  api.getHistoryActions.mockReset().mockResolvedValue(['done', 'listen'])
  api.getHistory.mockReset().mockResolvedValue([
    { id: 5, ts: '2026-03-08T15:05:00', action: 'done', action_label: 'Прослушано', book: 'Кобзар' },
    { id: 4, ts: '2026-03-08T14:05:00', action: 'listen', action_label: 'Слушаю', book: 'Вий' },
  ])
})

describe('History', () => {
  it('a guest is offered to sign in', async () => {
    i18n.global.locale.value = 'ru'
    isLoggedIn.value = false
    api.getHistory.mockRejectedValue(new Error('Not authenticated'))
    const w = await open()
    isLoggedIn.value = true
    expect(w.text()).not.toContain('Повторить')
    await w
      .findAll('button')
      .find((b) => b.text() === 'Войти')!
      .trigger('click')
    expect(push).toHaveBeenCalledWith('/login')
  })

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

  it('the server speaks UTC, the day and the hour are those of the listener', async () => {
    vi.stubEnv('TZ', 'Europe/Kyiv')
    i18n.global.locale.value = 'ru'
    const entry = { action: 'done', action_label: 'Прослушано' }
    api.getHistory.mockResolvedValue([
      { ...entry, id: 2, ts: '2026-03-08 22:30:00', book: 'Кобзар' },
      { ...entry, id: 1, ts: '2026-03-08 21:30:00', book: 'Вий' },
    ])
    const w = await open()
    expect(w.findAll('h3').map((h) => h.text())).toEqual(['9 марта 2026 г.', '8 марта 2026 г.'])
    expect(w.text()).toMatch(/Кобзар\s*00:30.*Вий\s*23:30/s)
  })

  it('only the filters that find something are offered', async () => {
    i18n.global.locale.value = 'ru'
    const chips = (w: Awaited<ReturnType<typeof open>>) => w.findAll('[aria-pressed]').map((b) => b.text())
    expect(chips(await open())).toEqual(['Все', 'Слушаю', 'Прослушано'])
    api.getHistoryActions.mockResolvedValue(['listen'])
    expect(chips(await open())).toEqual([])
  })

  it('the filter goes away with its last entry', async () => {
    i18n.global.locale.value = 'ru'
    api.deleteHistoryEntry.mockResolvedValue({ ok: true })
    const w = await open()
    await w
      .findAll('[aria-pressed]')
      .find((b) => b.text() === 'Прослушано')!
      .trigger('click')
    await flushPromises()
    expect(api.getHistory).toHaveBeenLastCalledWith({ action: 'done' })
    api.getHistoryActions.mockResolvedValue(['listen'])
    await w.get('button[aria-label="Удалить"]').trigger('click')
    await flushPromises()
    expect(api.getHistory).toHaveBeenLastCalledWith({})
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
    expect((await open()).findAll('[data-testid="history-entry"]')[0]!.text()).toContain('Listened')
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
    const said = useToast().toasts.value.slice(-1)[0]!
    expect([said.message, said.action?.label]).toEqual(['Запись удалена', 'Вернуть'])
    api.restoreHistoryEntry.mockResolvedValue({ ok: true })
    said.action!.run()
    await flushPromises()
    expect(api.restoreHistoryEntry).toHaveBeenCalledWith(5)
    expect(w.text()).toContain('Кобзар')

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

  it('a second tap does not delete twice; «Вернуть» that failed can be pressed again', async () => {
    i18n.global.locale.value = 'ru'
    const { toasts } = useToast()
    toasts.value = []
    api.deleteHistoryEntry.mockReset().mockResolvedValue({ ok: true })
    const w = await open()
    const trash = w.get('button[aria-label="Удалить"]')
    await Promise.all([trash.trigger('click'), trash.trigger('click')])
    await flushPromises()
    expect(api.deleteHistoryEntry).toHaveBeenCalledTimes(1)
    expect(toasts.value.map(({ message }) => message)).toEqual(['Запись удалена'])

    api.restoreHistoryEntry.mockReset().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({})
    toasts.value[0]!.action!.run()
    await flushPromises()
    const said = toasts.value.slice(-1)[0]!
    expect([said.type, said.action?.label]).toEqual(['error', 'Вернуть'])
    said.action!.run()
    await flushPromises()
    expect(api.restoreHistoryEntry).toHaveBeenCalledTimes(2)
    expect(w.text()).toContain('Кобзар')
  })

  it('without a connection an entry comes back to its place', async () => {
    i18n.global.locale.value = 'ru'
    api.deleteHistoryEntry.mockReset().mockResolvedValue({ ok: true })
    api.restoreHistoryEntry.mockReset().mockResolvedValue({ ok: true })
    const w = await open()
    const books = () => w.findAll('[data-testid="history-entry"]').map((row) => row.text().match(/Кобзар|Вий/)![0])
    isOnline.value = false
    api.getHistory.mockRejectedValue(new TypeError('Failed to fetch'))
    await w.get('button[aria-label="Удалить"]').trigger('click')
    await flushPromises()
    expect(books()).toEqual(['Вий'])
    useToast().toasts.value.slice(-1)[0]!.action!.run()
    await flushPromises()
    isOnline.value = true
    expect(books()).toEqual(['Кобзар', 'Вий'])
  })
})
