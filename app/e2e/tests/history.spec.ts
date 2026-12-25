import { test, expect } from '../fixtures'

test.describe('History', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/history')
    await expect(page.locator('.fade-in').first().or(page.locator('text=История пуста'))).toBeVisible({
      timeout: 15_000,
    })
  })

  test('shows page title', async ({ page, takeScreenshot }) => {
    await expect(page.locator('h1.page-title')).toContainText('История')
    await takeScreenshot('history-page')
  })

  test('has action filter pills', async ({ page }) => {
    await page.route('**/api/history/actions', (route) => route.fulfill({ json: ['done', 'listen'] }))
    await page.reload()
    await expect(page.locator('main button[aria-pressed]')).toHaveText(['Все', 'Слушаю', 'Прослушано'])
  })

  test('search filters history entries', async ({ page, takeScreenshot }) => {
    const entry = { id: 1, ts: '2026-01-01 10:00:00', action: 'done', book: 'Кобзар', detail: '', rating: 0 }
    await page.route(/\/api\/history(\?|$)/, (route) =>
      route.fulfill({ json: route.request().url().includes('search=') ? [] : [entry] }),
    )
    await page.reload()
    await expect(page.getByTestId('history-entry')).toHaveCount(1)
    const search = page.locator('input[placeholder="Поиск по книге..."]')
    await search.fill('nonexistent-book-xyz')
    await page.waitForTimeout(500)

    await expect(page.locator('text=Ничего не найдено')).toBeVisible()
    await takeScreenshot('history-search')
  })
})
