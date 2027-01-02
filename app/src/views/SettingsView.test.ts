import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import { clearAll } from '../test/idbMemory'
import type { User } from '../types'
import { ApiError } from '../utils/apiError'
import SettingsView from './SettingsView.vue'
import settingsSource from './SettingsView.vue?raw'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const user = ref<User | null>(null)
const deletionRequest = vi.fn()
const setName = vi.fn()
const setEmail = vi.fn()
vi.mock('../composables/useAuth', () => ({
  useAuth: () => ({ user, isAdmin: ref(false), setName, setEmail, logout: vi.fn(), deletionRequest }),
}))
const deleteBook = vi.hoisted(() => vi.fn())
const native = ref(false)
vi.mock('../composables/useDownloads', () => ({
  useDownloads: () => ({
    isNative: native,
    downloadedBooks: ref([{ bookId: '7', title: 'Кобзар', author: '', tracks: [{}], totalSize: 1 }]),
    deleteBook,
  }),
}))
vi.mock('../composables/usePlayer', () => ({ PLAYBACK_SPEEDS: [1, 1.5], usePlayer: () => ({}) }))
vi.mock('../composables/useUserBooks', () => ({
  useUserBooks: () => ({ userBooks: ref([]), loadUserBooks: vi.fn(async () => {}) }),
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const api = vi.hoisted(() => ({
  getSessionStats: vi.fn(),
  getUserSettings: vi.fn(),
  getStreak: vi.fn(),
  getDashboard: vi.fn(),
  updateUserSettings: vi.fn(),
  updateProfile: vi.fn(),
  changePassword: vi.fn(),
  requestEmailChange: vi.fn(),
  confirmEmailChange: vi.fn(),
}))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))
const webPro = { canBuy: ref(false), freeLimit: ref<number | undefined>(5), load: vi.fn() }
vi.mock('../composables/useWebPro', () => ({ useWebPro: () => webPro }))

const anna = { user_id: 'anna', name: 'Анна', email: 'anna@example.com', role: 'user' } as User

async function open() {
  const w = mount(SettingsView, {
    global: {
      plugins: [i18n],
      stubs: { RouterLink: RouterLinkStub, PaywallModal: true },
      directives: { ripple: {} },
    },
  })
  await flushPromises()
  return w
}
const button = (w: Awaited<ReturnType<typeof open>>, label: string) =>
  w.findAll('button').find((b) => b.text() === label || b.attributes('aria-label') === label)
const goal = (w: Awaited<ReturnType<typeof open>>) => w.find<HTMLInputElement>('input[type="range"]')
const pointer = (kind: 'coarse' | 'fine') =>
  vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: q.includes(kind) }) as MediaQueryList)

beforeEach(() => {
  clearAll()
  localStorage.clear()
  vi.clearAllMocks()
  pointer('fine')
  i18n.global.locale.value = 'ru'
  user.value = null
  native.value = false
  webPro.canBuy.value = false
  const refused = new ApiError(401, 'Not authenticated')
  for (const call of Object.values(api)) call.mockRejectedValue(refused)
  deletionRequest.mockResolvedValue(false)
})

describe('a guest in Settings', () => {
  it('sets the yearly goal, and it stays after a restart', async () => {
    const w = await open()
    await goal(w).setValue('52')
    await flushPromises()
    expect(toast.error).not.toHaveBeenCalled()
    expect(api.updateUserSettings).not.toHaveBeenCalled()
    expect(goal(await open()).element.value).toBe('52')
  })

  it('the goal can be switched off', async () => {
    user.value = anna
    api.getSessionStats.mockResolvedValue({ total_hours: 2, today_min: 5, week_hours: 2, peak_hour: 0 })
    api.getDashboard.mockResolvedValue({ total_books: 12, total_done: 9, this_year_done: 4 })
    api.updateUserSettings.mockResolvedValue({})
    const w = await open()
    await goal(w).setValue('0')
    await flushPromises()
    expect(api.updateUserSettings).toHaveBeenCalledWith({ yearly_goal: 0 })
    expect(w.text()).toContain('Прослушано за год')
    expect(w.text()).not.toContain('/0')
  })

  it('a goal switched off while the page is still loading is not shown as it was', async () => {
    user.value = anna
    let answer = (_: object) => {}
    api.getUserSettings.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    api.updateUserSettings.mockResolvedValue({})
    const w = await open()
    await goal(w).setValue('0')
    answer({ yearly_goal: 30, playback_speed: 1 })
    await flushPromises()
    expect(goal(w).element.value).toBe('0')
  })

  it('is not offered to sign out or to delete an account', async () => {
    const w = await open()
    expect(button(w, 'Выйти')).toBeUndefined()
    expect(button(w, 'Запросить удаление аккаунта')).toBeUndefined()
    user.value = anna
    expect(button(await open(), 'Выйти')).toBeDefined()
  })
})

describe('Settings', () => {
  it('the goal of a signed-in listener goes to the server; a failure is said in human words', async () => {
    user.value = anna
    const w = await open()
    api.updateUserSettings.mockResolvedValueOnce({})
    await goal(w).setValue('30')
    await flushPromises()
    expect(api.updateUserSettings).toHaveBeenCalledWith({ yearly_goal: 30 })
    api.updateUserSettings.mockRejectedValueOnce(new ApiError(500, 'Internal server error'))
    await goal(w).setValue('31')
    await flushPromises()
    expect(toast.error).toHaveBeenCalledWith('Сервер Leerio не отвечает. Попробуйте позже')
  })

  it('keyboard shortcuts are for those who have a keyboard', async () => {
    expect(button(await open(), 'Горячие клавиши▸')).toBeDefined()
    pointer('coarse')
    expect((await open()).text()).not.toContain('Горячие клавиши')
  })

  it('asks before an offline copy is deleted', async () => {
    native.value = true
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const w = await open()
    await button(w, 'Удалить загрузку')!.trigger('click')
    expect(ask).toHaveBeenCalledWith('Удалить скачанную копию «Кобзар»?')
    expect(deleteBook).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    await button(w, 'Удалить загрузку')!.trigger('click')
    expect(deleteBook).toHaveBeenCalledWith('7')
  })

  it('what deleting the account means is said at the confirmation, which can be left', async () => {
    user.value = anna
    const w = await open()
    expect(w.text()).not.toContain('Данные на сервере удаляются')
    await button(w, 'Запросить удаление аккаунта')!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Данные на сервере удаляются')
    await w.find('input[autocomplete="one-time-code"]').setValue('123456')
    deletionRequest.mockRejectedValueOnce(new ApiError(400, 'Invalid or expired code'))
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toBe('Код неверный или устарел')
    await button(w, 'Отмена')!.trigger('click')
    expect(button(w, 'Запросить удаление аккаунта')).toBeDefined()
  })

  it('a request that waits can be withdrawn', async () => {
    user.value = anna
    deletionRequest.mockResolvedValueOnce(true)
    const w = await open()
    expect(w.text()).toContain('Запрос на удаление ожидает обработки')
    deletionRequest.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await button(w, 'Отозвать запрос')!.trigger('click')
    await flushPromises()
    expect(w.find('[role="alert"]').exists()).toBe(true)
    expect(button(w, 'Отозвать запрос')).toBeDefined()
    await button(w, 'Отозвать запрос')!.trigger('click')
    await flushPromises()
    expect(deletionRequest).toHaveBeenLastCalledWith('withdraw', '')
    expect(button(w, 'Запросить удаление аккаунта')).toBeDefined()
  })

  it('all speeds are in sight: they go on to the next line', async () => {
    const speeds = (await open()).get('.settings-speed-pill').element.parentElement!
    for (const line of [speeds, speeds.parentElement!]) {
      expect([...line.classList].filter((name) => name.endsWith('wrap'))).toEqual(['flex-wrap'])
    }
  })

  it('every row has the size of the others, a button or not', () => {
    expect(settingsSource).toMatch(/\.settings-row \{[^}]*font-size: 13px/)
  })

  it('nothing is counted while there is nothing to count', async () => {
    user.value = anna
    api.getSessionStats.mockResolvedValue({ total_hours: 0.01, today_min: 0, week_hours: 0, peak_hour: null })
    api.getStreak.mockResolvedValue({ current: 0, best: 0 })
    api.getDashboard.mockResolvedValue({ total_books: 0, total_done: 0, this_year_done: 0 })
    let w = await open()
    expect(w.find('.settings-stat-bar').exists()).toBe(false)
    expect(w.text()).not.toContain('Книг в каталоге')
    api.getSessionStats.mockResolvedValue({ total_hours: 2, today_min: 5, week_hours: 2, peak_hour: 0 })
    api.getDashboard.mockResolvedValue({ total_books: 12, total_done: 0, this_year_done: 0 })
    w = await open()
    expect(w.text()).toContain(`${new Date(Date.UTC(2026, 11, 25)).getHours()}:00Пик активности`)
    expect(w.text()).toContain('Книг в каталоге12')
  })

  it('the goal of the year counts the books of this year', async () => {
    user.value = anna
    api.getSessionStats.mockResolvedValue({ total_hours: 2, today_min: 5, week_hours: 2, peak_hour: 0 })
    api.getDashboard.mockResolvedValue({ total_books: 12, total_done: 9, this_year_done: 4 })
    expect((await open()).get('.settings-stat-bar').text()).toContain('4/24Годовая цель')
  })

  it('Pro is offered on the web only where it can be bought', async () => {
    user.value = anna
    let w = await open()
    expect(button(w, 'Перейти на Pro')).toBeUndefined()
    expect(w.text()).toContain('0 / 5')
    webPro.canBuy.value = true
    w = await open()
    expect(button(w, 'Перейти на Pro')).toBeDefined()
  })

  it('no heading repeats the row under it', async () => {
    native.value = true
    const w = await open()
    for (const heading of w.findAll('.settings-group-label').map((p) => p.text())) {
      expect(w.findAll('.settings-row-label').map((row) => row.text())).not.toContain(heading)
    }
  })
})

describe('the account in Settings', () => {
  beforeEach(() => {
    user.value = { ...anna, has_password: true }
  })

  it('the name is changed', async () => {
    api.updateProfile.mockResolvedValue({ name: 'Ганна' })
    const w = await open()
    await button(w, 'Изменить')!.trigger('click')
    await w.get('form input').setValue(' Ганна ')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.updateProfile).toHaveBeenCalledWith('Ганна')
    expect(setName).toHaveBeenCalledWith('Ганна')
    expect(w.find('form').exists()).toBe(false)
  })

  it('the password is changed only with the present one', async () => {
    const w = await open()
    await button(w, 'Сменить пароль')!.trigger('click')
    const fill = async (now: string, next: string) => {
      await w.get('input[name="current"]').setValue(now)
      await w.get('input[name="password"]').setValue(next)
      await w.get('form').trigger('submit')
      await flushPromises()
    }
    await fill('password-1', 'short')
    expect(w.get('[role="alert"]').text()).toBe('Минимум 8 символов')
    api.changePassword.mockRejectedValueOnce(new ApiError(400, 'Wrong password'))
    await fill('wrong-one', 'password-2')
    expect(w.get('[role="alert"]').text()).toBe('Неверный пароль')
    api.changePassword.mockResolvedValueOnce({ ok: true })
    await fill('password-1', 'password-2')
    expect(api.changePassword).toHaveBeenLastCalledWith('password-1', 'password-2')
    expect(w.find('input[name="password"]').exists()).toBe(false)
  })

  it('the email is changed by the password and the code sent to the new one', async () => {
    const w = await open()
    await button(w, 'Сменить email')!.trigger('click')
    const submit = async (values: Record<string, string>) => {
      for (const [name, value] of Object.entries(values)) await w.get(`input[name="${name}"]`).setValue(value)
      await w.get('form').trigger('submit')
      await flushPromises()
    }
    const said = () => w.get('[role="alert"]').text()
    api.requestEmailChange.mockRejectedValueOnce(new ApiError(400, 'Wrong password'))
    await submit({ email: 'taken@example.com', current: 'wrong-one' })
    expect(said()).toBe('Неверный пароль')
    api.requestEmailChange.mockRejectedValueOnce(new ApiError(409, 'Email already registered'))
    await submit({ current: 'password-1' })
    expect(said()).toBe('Этот email уже зарегистрирован')
    api.requestEmailChange.mockResolvedValueOnce({ ok: true })
    await submit({ email: 'new@example.com' })
    expect(w.text()).toContain('Код отправлен на new@example.com')
    api.confirmEmailChange.mockRejectedValueOnce(new ApiError(400, 'Invalid or expired code'))
    await submit({ code: '000000' })
    expect(said()).toBe('Код неверный или устарел')
    expect(setEmail).not.toHaveBeenCalled()
    api.confirmEmailChange.mockResolvedValueOnce({ email: 'new@example.com' })
    await submit({ code: '123456' })
    expect(api.confirmEmailChange).toHaveBeenLastCalledWith('new@example.com', '123456')
    expect(setEmail).toHaveBeenCalledWith('new@example.com')
    expect(w.find('form').exists()).toBe(false)
  })

  it('an account that signs in with Google has neither a password nor an email to change', async () => {
    user.value = { ...anna, has_password: false }
    const w = await open()
    expect(button(w, 'Сменить пароль')).toBeUndefined()
    expect(button(w, 'Сменить email')).toBeUndefined()
  })
})
