/** The app is installed again: what was kept about a book in a folder of the phone comes back with the sign-in */
import type { Browser, Page } from '@playwright/test'
import { credentials } from '../credentials'
import { test, expect } from '../fixtures'

test.use({ storageState: { cookies: [], origins: [] } })

// It signs in three times, and the server lets no one try more than a few times a minute
test.skip(({ isMobile }) => !isMobile, 'the phone layout')

const folder = 'Роберт Чалдини - Психология влияния'

async function scanned(page: Page, folder: string) {
  await page.evaluate((folder) => {
    const id = `fs:${folder}`
    const folderPath = `Audiobooks/${folder}`
    const tracks = [1, 2, 3].map((n) => ({
      index: n - 1,
      filename: `0${n}.mp3`,
      path: `${folderPath}/0${n}.mp3`,
      duration: 600,
    }))
    const title = folder.split(' - ')[1]
    const book = { id, title, author: 'Роберт Чалдини', folderPath, tracks, sizeBytes: 3, synced: false, addedAt: '' }
    localStorage.setItem('leerio_fs_books', JSON.stringify({ [id]: book }))
  }, folder)
}

async function installed(browser: Browser, phone: object): Promise<Page> {
  const context = await browser.newContext({ ...phone, locale: 'ru-RU' })
  await context.addInitScript(() => {
    localStorage.setItem('leerio_onboarded', '1')
    localStorage.setItem('apk-prompt-dismissed', '1')
  })
  const page = await context.newPage()
  await page.goto('/login')
  return page
}

async function signIn(page: Page) {
  const { email, password } = credentials()
  await page.goto('/login')
  await page.locator('input[type="email"]').fill(email)
  await page.locator('input[type="password"]').fill(password)
  await page.locator('button[type="submit"]:has-text("Войти")').click()
  await expect(page).toHaveURL(/\/library/)
}

const placeOf = (page: Page, folder: string) =>
  page.evaluate((id) => JSON.parse(localStorage.getItem(`leerio_pos_${id}`) ?? 'null'), `fs:${folder}`)

/** As the player saves it after so many seconds of listening */
const listenedTo = (page: Page, folder: string, track_index: number, position: number, heard: number) =>
  page.evaluate(
    ([id, place]) =>
      localStorage.setItem(`leerio_pos_${id}`, JSON.stringify({ ...place, updated: new Date().toISOString() })),
    [`fs:${folder}`, { track_index, position, heard, by: `phone-${heard}` }] as const,
  )

test('a guest writes, signs in, installs the app again and has it all', async ({ browser, viewport }) => {
  test.slow()
  const phone = { viewport }
  const path = `/book/${encodeURIComponent(`fs:${folder}`)}`
  const sheet = (page: Page) => page.getByRole('dialog')

  const page = await installed(browser, phone)
  await scanned(page, folder)
  // As the version before the last one kept it: without the time
  await page.evaluate(
    (id) => localStorage.setItem(`leerio_pos_${id}`, JSON.stringify({ track_index: 2, position: 125 })),
    `fs:${folder}`,
  )
  await page.goto(path)
  await page.getByRole('button', { name: 'Оценка: 4 из 5' }).click()
  await page.getByTestId('open-note').click()
  await sheet(page).getByRole('textbox').fill('Взаимный обмен')
  await sheet(page).getByRole('button', { name: 'Готово' }).click()
  await page.getByTestId('open-tags').click()
  await sheet(page).getByRole('textbox').fill('дорога')
  await sheet(page).getByRole('textbox').press('Enter')
  await expect(sheet(page).getByRole('checkbox', { name: 'дорога' })).toBeChecked()

  await page.goto('/my-library')
  await expect(page.getByTestId('only-here')).toBeVisible()

  await signIn(page)
  await expect
    .poll(() => page.evaluate(() => fetch('/api/auth/me', { headers: { 'X-Leerio-App': '5' } }).then((r) => r.status)))
    .toBe(200)
  await page.waitForLoadState('networkidle')
  await page.context().close()

  const again = await installed(browser, phone)
  // Played for a moment before the sign-in: the place of the account stays
  await listenedTo(again, folder, 0, 10, 8)
  await signIn(again)
  await expect.poll(() => placeOf(again, folder)).toMatchObject({ track_index: 2, position: 125 })
  // The folder is not scanned yet: the note is there under its name
  await again.goto('/memory')
  await expect(again.getByText('Взаимный обмен').first()).toBeVisible()
  await expect(again.getByText(folder.split(' - ')[1]!).first()).toBeVisible()

  await scanned(again, folder)
  await again.goto(path)
  await expect(again.getByRole('button', { name: 'Оценка: 4 из 5' })).toHaveAttribute('aria-pressed', 'true')
  await expect(again.getByTestId('open-note')).toContainText('Взаимный обмен')
  await expect(again.getByTestId('open-tags')).toContainText('дорога')

  // Listened to longer without a connection, it is the later place, and the former one is a tap away
  await listenedTo(again, folder, 0, 300, 290)
  await again.reload()
  await expect(again.getByTestId('former-place')).toHaveText('Вернуться · Трек 3 из 3 · 2:05')
  await again.goto('/my-library')
  await expect(again.getByText(folder.split(' - ')[1]!).first()).toBeVisible()
  await expect(again.getByTestId('only-here')).toBeHidden()
  await again.goto(path)

  // Deleted by the listener, it does not come back
  again.on('dialog', (dialog) => void dialog.accept())
  await again.getByTestId('edit-book').click()
  await again.getByRole('button', { name: 'Удалить книгу' }).click()
  await expect(again).toHaveURL(/\/my-library/)
  await again.waitForLoadState('networkidle')
  await again.context().close()

  const third = await installed(browser, phone)
  await signIn(third)
  await third.waitForLoadState('networkidle')
  await scanned(third, folder)
  await third.goto(path)
  await expect(third.getByRole('button', { name: 'Оценка: 4 из 5' })).toHaveAttribute('aria-pressed', 'false')
  await expect(third.getByTestId('open-tags')).not.toContainText('дорога')
  expect(await placeOf(third, folder)).toBeNull()
  await third.context().close()
})
