/** Everything a listener keeps about books can be added, changed and deleted: without an account, on a phone */
import { test, expect } from '../fixtures'
import { BOOK, putBookOnDevice } from '../deviceBook'

test.use({ storageState: { cookies: [], origins: [] } })
test.skip(({ isMobile }) => !isMobile, 'the phone layout')

test.beforeEach(async ({ page }) => {
  await putBookOnDevice(page)
  await page.goto(`/book/${BOOK}`)
})

test('rating, note, quote, tag and collection of a book', async ({ page, takeScreenshot }) => {
  const sheet = page.getByRole('dialog')
  const close = async () => {
    await page.goBack()
    await expect(sheet).toBeHidden()
  }

  await page.getByRole('button', { name: 'Оценка: 4 из 5' }).click()
  await expect(page.getByRole('button', { name: 'Оценка: 4 из 5' })).toHaveAttribute('aria-pressed', 'true')

  await page.getByTestId('open-note').click()
  await sheet.getByRole('textbox').fill('Слухати взимку, біля вікна')
  await takeScreenshot('records-2-note')
  await sheet.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByTestId('open-note')).toContainText('біля вікна')

  await page.getByTestId('open-quotes').click()
  await sheet.getByRole('textbox').fill('Реве та стогне Дніпр широкий')
  await sheet.getByRole('button', { name: 'Добавить' }).click()
  await expect(sheet.getByTestId('quote')).toHaveCount(1)
  await takeScreenshot('records-3-quotes')
  await sheet.getByRole('button', { name: 'Изменить' }).click()
  await takeScreenshot('records-4-quote-edit')
  await sheet.getByRole('button', { name: 'Удалить' }).click()
  await expect(sheet.getByTestId('quote')).toHaveCount(0)
  await page.getByRole('button', { name: 'Вернуть' }).click()
  await expect(sheet.getByTestId('quote')).toHaveCount(1)
  await close()

  await page.getByTestId('open-tags').click()
  for (const tag of ['класика', 'дорога']) {
    await sheet.getByRole('textbox').fill(tag)
    await sheet.getByRole('textbox').press('Enter')
    await expect(sheet.getByRole('checkbox', { name: tag })).toBeChecked()
  }
  await takeScreenshot('records-5-tags')
  await close()

  await page.getByTestId('open-collections').click()
  await sheet.getByRole('textbox').fill('На зиму')
  await sheet.getByRole('textbox').press('Enter')
  await expect(sheet.getByRole('checkbox', { name: 'На зиму' })).toBeChecked()
  await takeScreenshot('records-6-collections')
  await close()
  await takeScreenshot('records-1-book')

  await page.reload()
  await expect(page.getByTestId('open-tags')).toContainText('класика, дорога')

  await page.goto('/my-library')
  await page.getByRole('button', { name: 'дорога' }).click()
  await takeScreenshot('records-7-library')
  await page.getByRole('link', { name: 'Коллекции' }).click()
  await takeScreenshot('records-8-collections')
  await page.getByTestId('collection').click()
  await expect(page.getByTestId('collection-book')).toHaveCount(1)
  await takeScreenshot('records-9-collection')
  await page.getByRole('button', { name: 'Книги' }).click()
  await takeScreenshot('records-10-pick')
  await sheet.getByRole('button', { name: 'Готово' }).click()
  await page.getByRole('button', { name: 'Изменить' }).click()
  await takeScreenshot('records-11-collection-edit')
  await page.getByRole('button', { name: 'Удалить' }).click()
  await expect(page).toHaveURL(/\/collections$/)
  await page.getByRole('button', { name: 'Вернуть' }).click()
  await expect(page.getByTestId('collection')).toHaveCount(1)

  await page.goto('/memory')
  await expect(page.locator('article')).toHaveCount(2)
  await page.getByRole('button', { name: 'Изменить' }).first().click()
  await takeScreenshot('records-12-memory')
})
