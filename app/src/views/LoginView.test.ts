import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import i18n from '../i18n'
import { ApiError } from '../utils/apiError'
import LoginView from './LoginView.vue'

const auth = vi.hoisted(() => ({ loginWithPassword: vi.fn() }))
vi.mock('../composables/useAuth', () => ({ useAuth: () => auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))
// The template's /logo.png is a file of public/, which the test runner cannot load
vi.mock('/logo.png', () => ({ default: '/logo.png' }))

async function signIn(reject: unknown) {
  auth.loginWithPassword.mockRejectedValueOnce(reject)
  const w = mount(LoginView, { global: { plugins: [i18n], mocks: { $router: { back: vi.fn() } } } })
  await w.find('input[type="email"]').setValue('me@example.com')
  await w.find('input[type="password"]').setValue('secret123')
  await w.find('form').trigger('submit')
  await flushPromises()
  return w
}

describe('LoginView: what a failed sign-in says', () => {
  beforeEach(() => {
    auth.loginWithPassword.mockReset()
    i18n.global.locale.value = 'ru'
    // Google's script is already "loaded": the view does not reach for the network
    window.google = { accounts: { id: { initialize: vi.fn(), renderButton: vi.fn() } } }
  })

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
    vi.useFakeTimers()
    window.google = undefined
    // The script was asked for on an earlier visit and never came
    const script = document.createElement('div')
    script.innerHTML = '<script src="https://accounts.google.com/gsi/client"></script>'
    document.head.append(script)
    const w = mount(LoginView, { global: { plugins: [i18n], mocks: { $router: { back: vi.fn() } } } })
    await vi.advanceTimersByTimeAsync(5000)
    vi.useRealTimers()
    script.remove()
    expect(w.find('#google-signin-btn').exists()).toBe(false)
    expect(w.text()).not.toContain('Google')
    expect(w.text()).not.toContain('или')
  })
})
