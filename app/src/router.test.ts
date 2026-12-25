import { beforeEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import en from './i18n/locales/en'
import i18n from './i18n'
import router from './router'

vi.mock('./composables/useAuth', () => ({
  useAuth: () => ({ checkAuth: vi.fn(), isLoggedIn: { value: false } }),
}))

beforeEach(() => {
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
