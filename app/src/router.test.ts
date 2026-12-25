import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import en from './i18n/locales/en'
import i18n from './i18n'
import router from './router'

const env = vi.hoisted(() => ({ signedIn: false, native: false }))
vi.mock('./composables/useAuth', () => ({
  useAuth: () => ({ checkAuth: vi.fn(), isLoggedIn: { value: env.signedIn } }),
}))
vi.mock('@capacitor/core', async (original) => ({
  ...(await original<typeof import('@capacitor/core')>()),
  Capacitor: { isNativePlatform: () => env.native, isPluginAvailable: () => false, getPlatform: () => 'web' },
}))
vi.mock('/logo.png', () => ({ default: '/logo.png' }))

beforeEach(() => {
  localStorage.clear()
  Object.assign(env, { signedIn: false, native: false })
  localStorage.setItem('leerio_onboarded', '1')
  i18n.global.locale.value = 'ru'
})

it('every page names its tab in the language of the app', () => {
  const pages = router.getRoutes().filter((r) => !r.redirect && r.name !== 'book')
  expect(pages.length).toBeGreaterThan(10)
  for (const { path, meta } of pages) expect(i18n.global.te(meta.title as string), path).toBe(true)
})

it('the tab follows the page and the language', async () => {
  await router.push('/cloud')
  expect(document.title).toBe('Облако — Leerio')
  i18n.global.locale.value = 'en'
  await nextTick()
  expect(document.title).toBe(`${en.cloud.title} — Leerio`)
})

describe('the first address of the site', () => {
  async function from(path: string) {
    await router.push('/legal/dmca')
    await router.push(path)
    return router.currentRoute.value.name
  }
  beforeEach(() => localStorage.clear())

  it('tells a new person what this is, and welcomes them further in', async () => {
    expect(await from('/')).toBe('landing')
    expect(await from('/library')).toBe('welcome')
  })

  it.each([
    ['has gone through the welcome', 'leerio_onboarded', '1'],
    ['has listened to a book', 'leerio_last_played', '{"id":"1"}'],
    ['has added a book', 'leerio_local_books', '[]'],
  ])('leads a guest who %s to their books', async (_who, key, value) => {
    localStorage.setItem(key, value)
    expect(await from('/')).toBe('my-library')
    expect(await from('/library')).toBe('library')
  })

  it('leads the app to the books of the device', async () => {
    env.native = true
    localStorage.setItem('leerio_onboarded', '1')
    expect(await from('/')).toBe('my-library')
  })

  it('leads whoever is signed in to the catalog', async () => {
    env.signedIn = true
    localStorage.setItem('leerio_onboarded', '1')
    expect(await from('/')).toBe('library')
  })
})
