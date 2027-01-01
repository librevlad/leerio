import { test, expect } from '../fixtures'

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/settings')
    await expect(page.locator('h1.page-title')).toContainText('Настройки', { timeout: 15_000 })
  })

  test('shows page title', async ({ page, takeScreenshot }) => {
    await expect(page.locator('h1.page-title')).toContainText('Настройки')
    await takeScreenshot('settings-page')
  })

  test('displays profile info', async ({ page }) => {
    // Profile card with user email
    await expect(page.locator('text=@').first()).toBeVisible()
  })

  test('shows admin badge for admin user', async ({ page, takeScreenshot }) => {
    const adminBadge = page.locator('text=ADMIN')
    // Seed user is admin
    await expect(adminBadge).toBeVisible()
    await takeScreenshot('settings-admin')
  })

  test('shows storage section', async ({ page }) => {
    await expect(page.locator('text=Хранилище')).toBeVisible()
  })

  test('has logout button', async ({ page, takeScreenshot }) => {
    const logoutBtn = page.locator('main button:has-text("Выйти"), main >> text=Выйти').first()
    await expect(logoutBtn).toBeVisible()
    await takeScreenshot('settings-logout')
  })

  test('at 1440 px every speed is inside its card, and all rows are written in one size', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const outside = await page
      .locator('main .settings-speed-pill')
      .evaluateAll((pills) =>
        pills
          .filter(
            (el) => el.getBoundingClientRect().right > el.closest('.settings-group')!.getBoundingClientRect().right,
          )
          .map((el) => el.textContent),
      )
    expect(outside).toEqual([])
    const sizes = await page
      .locator('main .settings-row')
      .evaluateAll((rows) => [...new Set(rows.map((el) => getComputedStyle(el).fontSize))])
    expect(sizes).toEqual(['13px'])
  })

  test('fits a 360 px screen in every language', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    for (const language of ['English', 'Українська', 'Русский']) {
      await page.locator(`main button:has-text("${language}")`).click()
      const cut = await page
        .locator('main, main .settings-group, main .settings-row')
        .evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent))
      expect(cut, language).toEqual([])
    }
  })
})

test.describe('Settings of a guest', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('the yearly goal stays on the device, there is nothing to sign out of', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('leerio_onboarded', '1'))
    await page.goto('/settings')
    const goal = page.locator('main input[type="range"]')
    await expect(goal).toBeVisible()
    expect((await goal.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await goal.fill('52')
    await expect(page.locator('text=Произошла ошибка')).toBeHidden()
    await expect(page.locator('main button:has-text("Выйти")')).toHaveCount(0)
    await page.reload()
    await expect(goal).toHaveValue('52')
  })
})
