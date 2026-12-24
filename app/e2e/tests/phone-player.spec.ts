/**
 * Phone: listen to a book kept on the device, set the sleep timer, bookmark, edit, delete,
 * then correct the book's title. No server and no account are involved.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'

const BOOK = 'lb:phone-player'

test.use({ storageState: { cookies: [], origins: [] } })
test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, 'phone layout only')

/** Three ten-minute silent chapters in the browser's own storage */
async function putBookOnDevice(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('leerio_onboarded', '1')
    localStorage.setItem('apk-prompt-dismissed', '1')
  })
  await page.goto('/my-library')
  await page.evaluate(async (id) => {
    const rate = 8000
    const seconds = 600
    const wav = new DataView(new ArrayBuffer(44 + rate * seconds))
    const text = (at: number, s: string) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)))
    text(0, 'RIFF')
    wav.setUint32(4, 36 + rate * seconds, true)
    text(8, 'WAVEfmt ')
    wav.setUint32(16, 16, true)
    wav.setUint16(20, 1, true)
    wav.setUint16(22, 1, true)
    wav.setUint32(24, rate, true)
    wav.setUint32(28, rate, true)
    wav.setUint16(32, 1, true)
    wav.setUint16(34, 8, true)
    text(36, 'data')
    wav.setUint32(40, rate * seconds, true)
    new Uint8Array(wav.buffer, 44).fill(128)
    const blob = new Blob([wav.buffer], { type: 'audio/wav' })

    const chapters = ['01 Вступ.wav', '02 Дитинство.wav', '03 Дорога.wav']
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('leerio_local_audio', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('tracks')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('tracks', 'readwrite')
      chapters.forEach((_, i) => tx.objectStore('tracks').put(blob, `${id}/${i}`))
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    const tracks = chapters.map((filename, index) => ({ index, filename, path: `${id}/${index}`, duration: seconds }))
    localStorage.setItem(
      'leerio_local_books',
      JSON.stringify([{ id, title: 'kobzar_audio_final', author: '', tracks, addedAt: '2026-12-24' }]),
    )
  }, BOOK)
}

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
