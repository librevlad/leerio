import { afterEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { ApiError, toApiError } from './apiError'
import { errorText } from './errorText'

const actions = [undefined, 'signIn', 'google', 'register', 'code', 'youtube'] as const

const failures = [
  new TypeError('Failed to fetch'),
  new TypeError('NetworkError when attempting to fetch resource.'),
  new TypeError('Load failed'),
  new DOMException('Auth check timed out', 'TimeoutError'),
  new DOMException("Failed to execute 'setItem' on 'Storage': exceeded the quota", 'QuotaExceededError'),
  new TypeError("Cannot read properties of undefined (reading 'id')"),
  new Error('WASM load failed'),
  'a string',
  undefined,
  ...[400, 401, 403, 404, 409, 413, 418, 422, 429, 500, 502, 503].map(
    (status) => new ApiError(status, 'Server says no'),
  ),
]

afterEach(() => {
  i18n.global.locale.value = 'en'
})

describe('errorText', () => {
  it.each(['ru', 'uk', 'en'] as const)(
    '%s: legacy and new protocol gates are distinct from ordinary 503 errors',
    async (locale) => {
      i18n.global.locale.value = locale
      for (const status of [503, 426]) {
        const failure = await toApiError(new Response('{"detail":"This version of the app is too old"}', { status }))
        expect(errorText(failure, 'google')).toBe(
          [
            i18n.global.t('errors.protocolTransition'),
            i18n.global.t('errors.protocolLocal'),
            i18n.global.t('errors.protocolUpdate'),
          ].join(' '),
        )
      }
      expect(errorText(new ApiError(503, 'Email delivery unavailable'), 'code')).toBe(i18n.global.t('errors.mail'))
      expect(errorText(new ApiError(503, 'backend unavailable'), 'google')).toBe(i18n.global.t('login.noServer'))
    },
  )
  it.each(['ru', 'uk'] as const)('%s: every failure is a sentence in that language', (locale) => {
    i18n.global.locale.value = locale
    for (const action of actions) {
      for (const failure of failures) {
        const text = errorText(failure, action)
        expect(text).toMatch(/^[А-ЯІЇЄҐ]/)
        expect(text.replace(/Leerio|Google|email/g, '')).not.toMatch(/[a-z]|\d{3}/i)
      }
    }
  })

  it('tells apart what the person can do about it', () => {
    i18n.global.locale.value = 'ru'
    expect(errorText(new TypeError('Failed to fetch'))).toContain('Проверьте интернет')
    expect(errorText(new ApiError(502, '<html>'))).toContain('Попробуйте позже')
    expect(errorText(new ApiError(429, ''))).toContain('через минуту')
    expect(errorText(new ApiError(413, ''))).toContain('слишком большой')
    expect(errorText(new ApiError(401, ''))).toBe('Войдите в аккаунт')
    expect(errorText(new ApiError(401, ''), 'signIn')).toBe('Неверный email или пароль')
    expect(errorText(new ApiError(400, ''), 'code')).toBe('Код неверный или устарел')
    expect(errorText(new ApiError(409, ''), 'register')).toBe('Этот email уже зарегистрирован')
    expect(errorText(new ApiError(503, ''), 'code')).toBe('Письмо не отправилось')
  })

  it('a mistake in the code is not blamed on the network', () => {
    expect(errorText(new TypeError('x is not a function'))).toBe('Something went wrong. Try again')
  })
})

describe('toApiError', () => {
  it('keeps the status, and the words of the server for logs only', async () => {
    const json = await toApiError(new Response('{"detail":"Invalid book ID"}', { status: 400 }))
    expect(json).toMatchObject({ status: 400, message: '400: Invalid book ID' })
    const html = await toApiError(new Response('<html>Bad Gateway</html>', { status: 502 }))
    expect(html).toMatchObject({ status: 502, message: '502: <html>Bad Gateway</html>' })
  })
})
