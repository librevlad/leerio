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
    const covered = () =>
      last.evaluate((button) => {
        for (const el of [document.scrollingElement!, ...document.querySelectorAll('main')])
          el.scrollTo({ top: 1e6, behavior: 'instant' })
        const { x, y, width, height } = button.getBoundingClientRect()
        const over = [0.1, 0.5, 0.9]
          .map((at) => document.elementFromPoint(x + width / 2, y + height * at))
          .find((el) => !button.contains(el))
        return over === undefined ? '' : `${over?.outerHTML.slice(0, 200)} at ${Math.round(y)} of ${innerHeight}`
      })
    await expect.poll(covered).toBe('')
  })
}
