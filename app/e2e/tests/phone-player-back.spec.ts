/**
 * Phone: "Back" closes what is on top, the player fits a phone lying on its side, car mode makes no
 * copies of a bookmark, a finished book starts over. A device book, no server and no account.
 */
import type { Locator, Page } from '@playwright/test'
import { BOOK, putBookOnDevice } from '../deviceBook'
import { test, expect } from '../fixtures'

test.use({ storageState: { cookies: [], origins: [] } })
test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, 'phone layout only')

async function openPlayer(page: Page): Promise<Locator> {
  await putBookOnDevice(page)
  await page.reload()
  await page.locator(`a[href="/book/${BOOK}"]`).first().click()
  await expect(page).toHaveURL(/\/book\//)
  await page.locator('button.btn-primary').first().click()
  const player = page.getByTestId('fullscreen-player')
  await expect(player).toBeVisible()
  await page.waitForTimeout(500) // the player slides in
  return player
}

test('Back closes the bookmarks, the menu and the player before it leaves the page', async ({ page }) => {
  const player = await openPlayer(page)

  await player.getByTestId('open-bookmarks').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(player).toBeVisible()

  await player.getByTestId('sleep-button').click()
  await expect(player.getByRole('group', { name: 'Таймер сна' })).toBeVisible()
  await page.goBack()
  await expect(player.getByRole('group', { name: 'Таймер сна' })).toBeHidden()
  await expect(player).toBeVisible()

  await page.goBack()
  await expect(player).toBeHidden()
  await expect(page).toHaveURL(/\/book\//)

  // Closed by its button, the player leaves no empty step behind
  await page.getByTestId('close-player').locator('xpath=..').getByRole('button').first().click()
  await expect(player).toBeVisible()
  await player.getByRole('button', { name: 'Свернуть плеер' }).click()
  await expect(player).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(/\/my-library/)
})

test('car mode: chapters, one bookmark for two presses, and Back to the book', async ({ page, takeScreenshot }) => {
  const player = await openPlayer(page)
  await player.getByTestId('car-mode').click()
  await expect(page).toHaveURL(/\/car/)
  await expect(player).toBeHidden()
  const exit = await page.getByRole('button', { name: 'Выйти из авторежима' }).boundingBox()
  expect(exit!.y).toBeGreaterThanOrEqual(24)
  await page.getByRole('button', { name: 'Следующий трек' }).click()
  await expect(page.getByText('02 Дитинство')).toBeVisible()

  const mark = page.getByRole('button', { name: 'Добавить закладку' })
  await mark.click()
  await mark.click()
  await expect(page.getByText('Закладка добавлена')).toBeInViewport()
  await takeScreenshot('phone-car-mode')

  await page.goBack()
  await expect(page).toHaveURL(/\/book\//)
  await expect(player).toBeHidden()
  await page.getByTestId('close-player').locator('xpath=..').getByRole('button').first().click()
  await expect(player.getByTestId('open-bookmarks')).toContainText('1')
})

/** Every control on the screen lies inside it, and nothing covers it */
async function expectReachable(within: Locator) {
  const lost = await within.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>('button, input')]
      .filter((el) => el.offsetParent !== null && !el.closest('.overflow-y-auto'))
      .filter((el) => {
        const box = el.getBoundingClientRect()
        const inside =
          box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return !inside || !top || !(el.contains(top) || top.contains(el))
      })
      .map((el) => el.getAttribute('aria-label') || el.textContent?.trim()),
  )
  expect(lost).toEqual([])
}

for (const [width, height] of [
  [852, 393],
  [640, 360],
  [360, 640],
] as const) {
  test(`every control of the player is reachable at ${width}x${height}`, async ({ page, takeScreenshot }) => {
    const player = await openPlayer(page)
    await page.setViewportSize({ width, height })
    await expectReachable(player)
    await takeScreenshot(`phone-${width}x${height}`)

    await player.getByTestId('sleep-button').click()
    await expectReachable(player.getByRole('group', { name: 'Таймер сна' }))
    await takeScreenshot(`phone-${width}x${height}-sleep`)
    await player.getByRole('button', { name: '15 мин', exact: true }).click()

    await player.getByTestId('speed-button').click()
    await expectReachable(player.getByTestId('speed-control').last())
    await takeScreenshot(`phone-${width}x${height}-speed`)
    await player.getByRole('button', { name: '1.5x', exact: true }).click()

    await player.getByTestId('toggle-tracks').click()
    await expectReachable(player)
    await expect(player.getByText('03 Дорога').last()).toBeInViewport()
    await takeScreenshot(`phone-${width}x${height}-tracks`)
  })
}

test('a book listened to the end starts over, and the player can be closed', async ({ page }) => {
  const player = await openPlayer(page)
  await player.getByTestId('toggle-tracks').click()
  await player.getByText('03 Дорога').last().click()
  await expect(player.locator('input.seek-bar-input').last()).toHaveAttribute('max', '600')
  await expect(player.getByRole('button', { name: 'Пауза' })).toBeVisible()
  await player.locator('input.seek-bar-input').last().fill('598')
  // The play button of a finished book, not the row in the list of chapters
  await expect(player.locator('button[aria-label="Слушать сначала"]').last()).toBeVisible({ timeout: 15_000 })

  await player.getByRole('button', { name: 'Свернуть плеер' }).click()
  await expect(page.locator('button.btn-primary').first()).toHaveText('Слушать сначала')
  await page.getByTestId('close-player').click()
  await expect(page.getByTestId('close-player')).toBeHidden()
  await page.reload()
  await expect(page.locator('button.btn-primary').first()).toHaveText('Слушать сначала')
})
