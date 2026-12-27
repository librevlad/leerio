/** The end of "My" on a phone: nothing stands over the buttons of the last book */
import { putBookOnDevice } from '../deviceBook'
import { test, expect } from '../fixtures'

test.use({ storageState: { cookies: [], origins: [] } })

for (const playing of [false, true]) {
  test(`the last book can be deleted, the player on screen: ${playing}`, async ({ page }) => {
    await putBookOnDevice(page)
    await page.evaluate((playing) => {
      const [book] = JSON.parse(localStorage.getItem('leerio_local_books')!)
      const many = Array.from({ length: 20 }, (_, i) => ({ ...book, id: `lb:${i}`, title: `Книга ${i + 10}` }))
      localStorage.setItem('leerio_local_books', JSON.stringify([book, ...many]))
      const { id, title, author } = book
      if (playing) localStorage.setItem('leerio_last_played', JSON.stringify({ id, title, author }))
    }, playing)
    await page.goto('/my-library')
    if (playing) await expect(page.getByRole('button', { name: 'Закрыть плеер' })).toBeVisible()
    const last = page.getByRole('button', { name: 'Удалить книгу' }).last()
    await page.evaluate(() => {
      for (const el of [document.scrollingElement!, ...document.querySelectorAll('main')]) el.scrollTo(0, 1e6)
    })
    await page.waitForTimeout(600)
    const isOnTop = await last.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return [0.1, 0.5, 0.9].every((at) => button.contains(document.elementFromPoint(x + width / 2, y + height * at)))
    })
    expect(isOnTop).toBe(true)
  })
}
