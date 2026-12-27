import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import i18n from '../i18n'
import { ApiError } from '../utils/apiError'
import LoginView from './LoginView.vue'

const auth = vi.hoisted(() => ({
  loginWithPassword: vi.fn(),
  register: vi.fn(async () => {}),
  forgotPassword: vi.fn(async () => {}),
  resetPassword: vi.fn(),
  continueTo: vi.fn(),
}))
const api = vi.hoisted(() => ({ checkResetCode: vi.fn() }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))
vi.mock('../composables/useAuth', () => ({ useAuth: () => auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }))
// The template's /logo.png is a file of public/, which the test runner cannot load
vi.mock('/logo.png', () => ({ default: '/logo.png' }))

const open = () => mount(LoginView, { global: { plugins: [i18n], mocks: { $router: { back: vi.fn() } } } })

async function signIn(reject: unknown) {
  auth.loginWithPassword.mockRejectedValueOnce(reject)
  const w = open()
  await w.find('input[type="email"]').setValue('me@example.com')
  await w.find('input[type="password"]').setValue('secret123')
  await w.find('form').trigger('submit')
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
  // Google's script is already "loaded": the view does not reach for the network
  window.google = { accounts: { id: { initialize: vi.fn(), renderButton: vi.fn() } } }
})

it('there is one way to a new account', () => {
  const ways = open()
    .findAll('button')
    .filter((b) => b.text() === 'Создать аккаунт')
  expect(ways).toHaveLength(1)
})

it('the button of Google is still there after a look at the lost password', async () => {
  const w = open()
  const google = w.get('#google-signin-btn').element
  const press = (text: string) => button(w, text).trigger('click')
  await press('Забыли пароль?')
  await press('Назад к входу')
  expect(w.get('#google-signin-btn').element).toBe(google)
})

const button = (w: ReturnType<typeof open>, text: string) => w.findAll('button').find((b) => b.text() === text)!

describe('LoginView: a new account', () => {
  async function fill(changes: { name?: string; email?: string; password?: string; again?: string }) {
    const w = open()
    await button(w, 'Создать аккаунт').trigger('click')
    const { name = 'Леся', email = 'me@example.com', password = 'secret123', again = password } = changes
    const fields = w.findAll('form input')
    for (const [i, value] of [name, email, password, again].entries()) await fields[i]!.setValue(value)
    return w
  }

  it.each([
    [{ name: ' ' }, 'Введите имя'],
    [{ email: 'me@example' }, 'Проверьте email'],
    [{ password: 'short' }, 'Минимум 8 символов'],
    [{ again: 'another123' }, 'Пароли не совпадают'],
  ])('%o is named before anything is sent', async (changes, says) => {
    const w = await fill(changes)
    expect(w.get('form button[type="submit"]').attributes('disabled')).toBeUndefined()
    await w.get('form').trigger('submit')
    expect(w.get('.shake').text()).toBe(says)
    expect(auth.register).not.toHaveBeenCalled()
  })

  it.each([
    ['short', 'Минимум 8 символов'],
    ['longenough', 'Слабый'],
    ['LongEnough', 'Средний'],
    ['Long-Enough-1', 'Надёжный'],
  ])('the password "%s" is rated: %s', async (password, says) => {
    expect((await fill({ password })).text()).toContain(says)
  })

  it('goes on to the code when everything is right', async () => {
    const w = await fill({})
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(auth.register).toHaveBeenCalledWith('Леся', 'me@example.com', 'secret123')
    expect(w.text()).toContain('Проверьте почту')
  })
})

describe('LoginView: a forgotten password', () => {
  async function toCode() {
    const w = open()
    await button(w, 'Забыли пароль?').trigger('click')
    await w.get('input[type="email"]').setValue('me@example.com')
    await w.get('form').trigger('submit')
    await flushPromises()
    const enter = async (code: string) => {
      await w.get('input[name="code"]').setValue(code)
      await w.get('form').trigger('submit')
      await flushPromises()
    }
    return { w, enter }
  }

  it('a wrong code is named before a new password is asked for', async () => {
    const { w, enter } = await toCode()
    api.checkResetCode.mockRejectedValueOnce(new ApiError(400, 'Invalid or expired code'))
    await enter('000000')
    expect(w.text()).toContain('Код неверный или устарел')
    expect(w.find('input[name="new-password"]').exists()).toBe(false)
    api.checkResetCode.mockResolvedValueOnce({ ok: true })
    await enter('123456')
    expect(api.checkResetCode).toHaveBeenLastCalledWith('me@example.com', '123456')
    expect(w.text()).not.toContain('Код неверный')
    expect(w.find('input[name="new-password"]').exists()).toBe(true)
  })

  it('a code that expired meanwhile is entered again, the new password stays', async () => {
    const { w, enter } = await toCode()
    api.checkResetCode.mockResolvedValue({ ok: true })
    await enter('123456')
    await w.get('input[name="new-password"]').setValue('short')
    expect(w.text()).toContain('Минимум 8 символов')
    await w.get('input[name="new-password"]').setValue('password-2')
    await w.get('input[name="confirm-password"]').setValue('password-2')
    auth.resetPassword.mockRejectedValueOnce(new ApiError(400, 'Invalid or expired code'))
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.text()).toContain('Код неверный или устарел')
    await enter('654321')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(auth.resetPassword).toHaveBeenLastCalledWith('me@example.com', '654321', 'password-2')
    expect(auth.continueTo).toHaveBeenCalled()
  })
})

it('signed in from "My", it leads back there', async () => {
  auth.loginWithPassword.mockResolvedValue(undefined)
  window.history.replaceState({ back: '/my-library' }, '')
  const w = open()
  await w.get('input[type="email"]').setValue('me@example.com')
  await w.get('input[type="password"]').setValue('password-1')
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(auth.continueTo).toHaveBeenLastCalledWith('/my-library', expect.any(Function))
  window.history.replaceState(null, '')
})

describe('LoginView: what a failed sign-in says', () => {
  it('no server: a plain sentence, not "Failed to fetch"', async () => {
    const w = await signIn(new TypeError('Failed to fetch'))
    expect(w.text()).toContain('Нет связи с сервером Leerio')
    expect(w.text()).not.toContain('Failed to fetch')
  })

  it('a proxy error page (502) reads the same, without its HTML', async () => {
    const w = await signIn(new ApiError(502, '<html><body>Bad Gateway</body></html>'))
    expect(w.text()).toContain('Нет связи с сервером Leerio')
    expect(w.text()).not.toContain('Bad Gateway')
  })

  it('a wrong password is named in the language of the app, not in the words of the server', async () => {
    const w = await signIn(new ApiError(401, 'Invalid email or password'))
    expect(w.text()).toContain('Неверный email или пароль')
    expect(w.text()).not.toContain('Invalid')
  })

  it('no English on the Russian screen', async () => {
    const w = await signIn(new ApiError(401, 'x'))
    expect(w.text()).not.toContain('Back')
    expect(w.text()).toContain('Назад')
  })

  it('without Google the page simply offers email and password', async () => {
    window.google = undefined
    // The script was asked for on an earlier visit and never came
    const script = document.createElement('div')
    script.innerHTML = '<script src="https://accounts.google.com/gsi/client"></script>'
    document.head.append(script)
    const w = mount(LoginView, { global: { plugins: [i18n], mocks: { $router: { back: vi.fn() } } } })
    await flushPromises()
    script.remove()
    expect(w.find('#google-signin-btn').element.parentElement!.style.display).toBe('none')
  })
})
