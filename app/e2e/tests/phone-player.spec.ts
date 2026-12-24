/**
 * Phone: listen to a book kept on the device, set the sleep timer, bookmark, edit, delete,
 * then correct the book's title. No server and no account are involved.
 */
import { BOOK, putBookOnDevice } from '../deviceBook'
import { test, expect } from '../fixtures'

test.use({ storageState: { cookies: [], origins: [] } })
test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, 'phone layout only')

test('sleep timer, bookmarks and the right title, all on the phone', async ({ page, takeScreenshot }) => {
  await putBookOnDevice(page)

  await page.goto(`/book/${BOOK}`)
  await expect(page.locator('h1')).toHaveText('kobzar_audio_final')
  await takeScreenshot('phone-01-book')

  // The title from the file name is corrected by hand
  await page.getByTestId('edit-book').click()
  await page.locator('input[name="title"]').fill('Кобзар')
  await page.locator('input[name="author"]').fill('Тарас Шевченко')
  await page.waitForTimeout(400)
  await takeScreenshot('phone-02-edit')
  await page.locator('form button[type="submit"]').click()
  await expect(page.locator('h1')).toHaveText('Кобзар')
  await page.waitForTimeout(400)
  await takeScreenshot('phone-03-edited')

  const paused = page.getByRole('button', { name: 'На паузе', exact: true })
  await paused.click()
  await expect(paused).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(paused).toHaveAttribute('aria-pressed', 'true')

  await page.locator('button.btn-primary').first().click()
  const player = page.getByTestId('fullscreen-player')
  await expect(player).toBeVisible()
  await page.waitForTimeout(600)
  await takeScreenshot('phone-04-player')

  const phoneSleep = player.getByTestId('sleep-button')
  await phoneSleep.click()
  await takeScreenshot('phone-05-sleep-menu')
  await player.getByRole('button', { name: '30 мин', exact: true }).last().click()
  await expect(phoneSleep).toContainText('30 мин')

  await player.getByTestId('add-bookmark').click()
  await expect(player.getByTestId('open-bookmarks')).toContainText('1')
  await expect(page.getByText('Закладка добавлена')).toBeInViewport()
  await page.waitForTimeout(400)
  await takeScreenshot('phone-06-bookmark-added')

  await player.locator('input.seek-bar-input').last().fill('300')
  await player.getByTestId('open-bookmarks').click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByTestId('bookmark')).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Добавить закладку' }).click()
  await expect(sheet.getByTestId('bookmark')).toHaveCount(2)
  await page.waitForTimeout(400)
  await takeScreenshot('phone-07-bookmarks')

  const second = sheet.getByTestId('bookmark').nth(1)
  await second.getByRole('button', { name: 'Изменить закладку' }).click()
  await second.getByRole('textbox').fill('Перечитати вдома')
  await takeScreenshot('phone-08-note')
  await second.getByRole('button', { name: 'Сохранить' }).click()
  await expect(second).toContainText('Перечитати вдома')
  await takeScreenshot('phone-09-note-saved')

  const first = sheet.getByTestId('bookmark').nth(0)
  await first.getByRole('button', { name: 'Изменить закладку' }).click()
  await first.getByRole('button', { name: 'Удалить' }).click()
  await expect(sheet.getByTestId('bookmark')).toHaveCount(1)
  await page.waitForTimeout(400)
  await takeScreenshot('phone-10-deleted')
  await page.getByRole('button', { name: 'Вернуть', exact: true }).click()
  await expect(sheet.getByTestId('bookmark')).toHaveCount(2)

  // A bookmark leads to its place and leaves the listener in the player
  await sheet.getByText('Перечитати вдома').click()
  await expect(sheet).toBeHidden()
  await expect(player).toContainText('5:0')

  // All of it outlives a restart
  await page.reload()
  await expect(page.locator('h1')).toHaveText('Кобзар')
})
