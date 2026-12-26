import { readFileSync } from 'fs'
import { test, expect, type Page } from '@playwright/test'
import { api, books, chapter, device, log, shot, watch, phoneOnly } from './kit'

test('first run', async ({ browser }, info) => {
  const ctx = await browser.newContext({ ...(info.project.use as object) }); const page = await ctx.newPage(); watch(page, info.project.name + '/first')
  await page.goto('/'); await shot(page, info, 'w1-start')
  await page.goto('/welcome'); await shot(page, info, 'w2-welcome')
  await page.getByRole('button', { name: 'Продолжить' }).click(); await shot(page, info, 'w3-files')
  await page.locator('input[type=file]').first().setInputFiles([chapter('Кобзар 10.mp3'), chapter('Кобзар 2.mp3'), chapter('Кобзар 1.mp3')])
  await shot(page, info, 'w4-picked')
  await page.goBack(); await page.waitForTimeout(400); await page.getByRole('button', { name: 'Продолжить' }).click(); await shot(page, info, 'w5-back-keeps')
  await page.getByRole('button', { name: 'Продолжить' }).click(); await shot(page, info, 'w6-last')
  await page.getByRole('button', { name: 'Начать слушать' }).click()
  await expect(page).toHaveURL(/my-library/); await page.waitForTimeout(1500); await shot(page, info, 'w7-my')
  await page.goBack(); await page.waitForTimeout(700); await shot(page, info, 'w7b-my')
  await page.locator('main').getByText('Кобзар').first().click(); await shot(page, info, 'w8-book')
  await page.getByTestId('edit-book').click(); await shot(page, info, 'w10-edit')
  await page.locator('input[name=title]').fill('Кобзар новий')
  page.once('dialog', (d) => { log('dialog', d.message()); void d.dismiss() })
  await page.goBack(); await page.waitForTimeout(500)
  await expect.soft(page.locator('input[name=title]')).toHaveValue('Кобзар новий')
  await page.getByRole('button', { name: 'Сохранить' }).click(); await expect.soft(page.locator('h1')).toHaveText('Кобзар новий')
  await shot(page, info, 'w11-renamed')
})

test('backup', async ({ browser }, info) => {
  phoneOnly(info)
  const { page } = await device(browser, info)
  await page.goto('/upload?tab=local'); await shot(page, info, 'b1-upload')
  await page.locator('input[type=file]').first().setInputFiles([chapter('01.mp3'), chapter('02.mp3')]); await shot(page, info, 'b2-files')
  const title = page.locator('input[type=text]').first(); await title.fill('Моя книга')
  await page.getByRole('button', { name: /Добавить/ }).last().click(); await page.waitForURL(/book|my-library/); await shot(page, info, 'b3-added')
  await page.goBack(); await page.waitForTimeout(600); if (!page.url().includes('/book/')) await page.getByText('Моя книга').first().click()
  await page.getByTestId('open-note').click(); await page.getByRole('dialog').getByRole('textbox').fill('Нотатка з копії'); await page.getByRole('dialog').getByRole('button', { name: 'Готово' }).click()
  await page.goto('/settings')
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Экспортировать копию' }).click()])
  const path = await file.path(); log('backup size', readFileSync(path).length); await shot(page, info, 'b4-exported')
  const other = await device(browser, info, undefined, 'new-phone')
  await other.page.goto('/settings')
  await other.page.locator('input[type=file]').first().setInputFiles(path); await other.page.waitForTimeout(700); await shot(other.page, info, 'b5-restored')
  await other.page.goto('/memory'); await expect.soft(other.page.getByText('Нотатка з копії')).toBeVisible(); await expect.soft(other.page.getByText('Моя книга').last()).toBeVisible(); await shot(other.page, info, 'b6-memory')
})

test('two devices', async ({ browser }, info) => {
  phoneOnly(info)
  const a = await device(browser, info, 'anna', 'anna1'); const b = await device(browser, info, 'anna', 'anna2')
  const [book] = await books(a.ctx); const id = book!.id
  await api(a.ctx, 'PUT', `/books/${id}/notes`, { text: 'основа' }); await api(a.ctx, 'PUT', `/user/rating/${id}`, { rating: 3 }); await api(a.ctx, 'PUT', `/books/${id}/tags`, { tags: ['зима'] })
  await api(a.ctx, 'PUT', `/user/book-status/${id}`, { status: 'reading' })
  for (const d of [a, b]) { await d.page.goto(`/book/${id}`); await expect(d.page.getByTestId('open-note')).toContainText('основа') }
  const note = async (p: Page, text: string) => { await p.getByTestId('open-note').click(); await p.getByRole('dialog').getByRole('textbox').fill(text); await p.getByRole('dialog').getByRole('button', { name: 'Готово' }).click(); await p.waitForTimeout(600) }
  await a.ctx.setOffline(true); await a.page.waitForTimeout(500)
  await note(a.page, 'основа, перший телефон'); await a.page.getByRole('button', { name: 'Оценка: 1 из 5' }).click(); await a.page.getByRole('button', { name: 'На паузе' }).click()
  await shot(a.page, info, 't1-offline')
  await b.page.waitForTimeout(1200)
  await note(b.page, 'основа, другий телефон'); await b.page.getByRole('button', { name: 'Оценка: 5 из 5' }).click(); await b.page.getByRole('button', { name: 'Прослушано' }).first().click(); await b.page.waitForTimeout(1500)
  await a.ctx.setOffline(false); await a.page.waitForTimeout(4000)
  await b.page.reload(); await b.page.waitForTimeout(3000)
  const s = async () => ({ note: (await api(a.ctx, 'GET', '/user/notes/all')).j?.[id], rating: (await api(a.ctx, 'GET', '/user/ratings/all')).j?.[id], status: (await api(a.ctx, 'GET', '/user/book-status')).j?.[id], tags: (await api(a.ctx, 'GET', '/user/tags/all')).j?.[id] })
  const now = await s(); log('two devices', JSON.stringify(now))
  expect.soft(now.note).toContain('перший'); expect.soft(now.note).toContain('другий'); expect.soft(now.rating?.rating).toBe(5); expect.soft(now.status?.status).toBe('done')
  await shot(a.page, info, 't2-a'); await shot(b.page, info, 't3-b')
  await a.page.getByTestId('open-note').click(); await shot(a.page, info, 't4-note')
  // a status taken off on one device stays off
  await b.page.getByRole('button', { name: 'Прослушано' }).first().click(); await b.page.waitForTimeout(1500)
  await a.page.reload(); await a.page.waitForTimeout(3000); const end = await s(); log('status off', JSON.stringify(end.status)); expect.soft(end.status?.status ?? '').toBe('')
  const h = (await api(a.ctx, 'GET', '/history')).j; log('history', JSON.stringify(h).slice(0, 900))
  await a.page.goto('/history'); await shot(a.page, info, 't5-history')
})

test('a guest joins', async ({ browser }, info) => {
  phoneOnly(info)
  const o = await device(browser, info, 'olena', 'olena-server'); const [book] = await books(o.ctx); const id = book!.id
  await api(o.ctx, 'PUT', `/books/${id}/notes`, { text: 'нотатка Олени' }); await api(o.ctx, 'PUT', `/user/rating/${id}`, { rating: 5 }); await api(o.ctx, 'PUT', `/books/${id}/tags`, { tags: ['зима'] }); await api(o.ctx, 'PUT', `/user/book-status/${id}`, { status: 'done' })
  await api(o.ctx, 'POST', '/collections', { name: 'Полка', books: [Number(id)], description: '' })
  const { page, ctx } = await device(browser, info)
  await page.goto(`/book/${id}`); await shot(page, info, 'g1-guest')
  await page.getByTestId('open-note').click(); await page.getByRole('dialog').getByRole('textbox').fill('нотатка гостя'); await page.getByRole('dialog').getByRole('button', { name: 'Готово' }).click()
  await page.getByRole('button', { name: 'Оценка: 1 из 5' }).click()
  await page.getByTestId('open-tags').click(); await page.getByRole('dialog').getByRole('textbox').fill('дорога'); await page.keyboard.press('Enter'); await page.waitForTimeout(400); await shot(page, info, 'g2-tags'); await page.goBack(); await page.waitForTimeout(400)
  await page.getByTestId('open-collections').click(); await page.getByRole('dialog').getByRole('textbox').fill('Полка'); await page.keyboard.press('Enter'); await page.waitForTimeout(400); await page.goBack()
  await page.goto('/login'); await shot(page, info, 'g3-login')
  await page.locator('input[type=email]').fill('olena@example.com'); await page.locator('input[type=password]').fill('password-1'); await page.locator('button[type=submit]').click()
  await page.waitForURL(/library/); await page.waitForTimeout(3000)
  const all = { note: (await api(ctx, 'GET', '/user/notes/all')).j[id], rating: (await api(ctx, 'GET', '/user/ratings/all')).j[id], tags: (await api(ctx, 'GET', '/user/tags/all')).j[id], status: (await api(ctx, 'GET', '/user/book-status')).j[id], shelves: (await api(ctx, 'GET', '/collections')).j }
  log('guest joined', JSON.stringify(all)); expect.soft(all.note).toContain('Олени'); expect.soft(all.note).toContain('гостя'); expect.soft(all.rating.rating).toBe(5); expect.soft(all.status.status).toBe('done'); expect.soft(all.shelves.length).toBe(1)
  await page.goto(`/book/${id}`); await shot(page, info, 'g4-joined')
  await page.goto('/settings'); await shot(page, info, 'g5-settings'); await page.getByRole('button', { name: 'Выйти' }).first().click(); await page.waitForURL(/login/)
  await page.goto('/memory'); await shot(page, info, 'g6-after-out'); await expect.soft(page.getByText('Олени')).toHaveCount(0)
})

test('all screens', async ({ browser }, info) => {
  const who = info.project.name === 'phone' ? 'ivan' : 'maria'; const { page, ctx } = await device(browser, info, who)
  const list = await books(ctx)
  for (const [i, b] of list.slice(0, 4).entries()) { await api(ctx, 'PUT', `/books/${b.id}/notes`, { text: `Нотатка ${i}` }); await api(ctx, 'PUT', `/user/book-status/${b.id}`, { status: ['reading', 'done', 'paused', 'want_to_read'][i] }); await api(ctx, 'PUT', `/books/${b.id}/progress`, { pct: 20 * (i + 1) }) }
  await api(ctx, 'POST', '/quotes', { text: 'Довга цитата. '.repeat(40), book: list[0]!.title, author: '', book_id: Number(list[0]!.id) }); await api(ctx, 'PUT', `/books/${list[0]!.id}/tags`, { tags: ['дорога'] })
  await api(ctx, 'POST', '/collections', { name: 'На зиму', books: list.slice(0, 3).map((b) => Number(b.id)), description: '' })
  for (const [name, path] of Object.entries({ library: '/library', my: '/my-library', book: `/book/${list[0]!.id}`, unopened: `/book/${list[9]!.id}`, memory: '/memory', collections: '/collections', history: '/history', settings: '/settings', upload: '/upload', cloud: '/cloud', narrate: '/narrate', youtube: '/youtube-import', car: '/car', dmca: '/legal/dmca', lost: '/nothing-here', scan: '/scan-results' })) {
    await page.goto(path); await page.waitForTimeout(1200); log('title', info.project.name, name, await page.title()); await shot(page, info, `s-${name}`)
    if (name === 'unopened') await expect.soft(page.getByRole('button', { name: 'Слушать', exact: true })).toBeVisible()
  }
  await page.goto('/settings'); await page.evaluate(() => scrollTo(0, 900)); await shot(page, info, 's-settings2'); await page.evaluate(() => scrollTo(0, 9000)); await shot(page, info, 's-settings3')
  await page.goto('/collections'); await page.getByTestId('collection').first().click(); await shot(page, info, 's-collection')
})

test('catalog and player', async ({ browser }, info) => {
  const { page, ctx } = await device(browser, info, info.project.name === 'phone' ? 'petro' : 'lesia'); const list = await books(ctx)
  await page.goto('/library'); await page.waitForTimeout(1000); await page.mouse.move(200, 400); await page.evaluate(() => scrollTo(0, 1400)); await page.waitForTimeout(700)
  const y = await page.evaluate(() => scrollY); const link = page.locator('main a[href^="/book/"]'); const n = await link.count(); let k = 0
  for (; k < n; k++) { const box = await link.nth(k).boundingBox(); if (box && box.y > 150) break }
  await link.nth(k).click(); await page.waitForURL(/book/); await page.waitForTimeout(800); await page.goBack(); await page.waitForTimeout(1500)
  const back = await page.evaluate(() => scrollY); log('scroll', info.project.name, y, back); expect.soft(Math.abs(back - y)).toBeLessThan(60); await shot(page, info, 'c1-back')
  const id = list[5]!.id; await page.goto(`/book/${id}`)
  await page.getByRole('button', { name: 'В библиотеку' }).click(); await page.waitForTimeout(1000); await page.goto('/my-library'); await expect.soft(page.getByText(list[5]!.title).first()).toBeVisible(); await shot(page, info, 'c2-my')
  await page.goto(`/book/${id}`); await page.getByRole('button', { name: /Слушать|Продолжить/ }).first().click(); await page.waitForTimeout(3000); await shot(page, info, 'c3-player')
  const time = () => page.evaluate(() => { const e = Object.entries(localStorage).filter(([k]) => k.startsWith('leerio_pos_')); return e.map(([k, v]) => k + v).join('|') })
  log('playing', await time())
  const next = page.getByRole('button', { name: 'Следующий трек' }).first(); await next.click(); await page.waitForTimeout(3000)
  await page.getByRole('button', { name: /Назад 15/ }).first().click(); await page.waitForTimeout(2500); log('back over the edge (want 0 ~48)', await time()); await shot(page, info, 'c4-edge')
  const mark = page.getByRole('button', { name: 'Добавить закладку' }).first(); if (await mark.count()) { await mark.click(); await mark.click({ force: true }).catch(() => {}); await mark.click({ force: true }).catch(() => {}); await page.waitForTimeout(800); log('bookmarks', JSON.stringify((await api(ctx, 'GET', '/user/bookmarks/all')).j)); await shot(page, info, 'c5-mark') }
  if (info.project.name === 'desktop') { await page.keyboard.press('Escape'); await page.waitForTimeout(600) } else { await page.goBack(); await page.waitForTimeout(600) }
  await shot(page, info, 'c6-mini'); await page.waitForTimeout(1500)
  const h = (await api(ctx, 'GET', '/history')).j; log('history', info.project.name, JSON.stringify(h.map((x: { action: string; book: string }) => x.action)))
  await ctx.setOffline(true); await page.waitForTimeout(800); await page.goto('/library').catch(() => {}); await page.waitForTimeout(2500); await shot(page, info, 'c7-offline')
  await ctx.setOffline(false); await page.waitForTimeout(2500); await shot(page, info, 'c8-online')
  const again = page.getByRole('button', { name: 'Повторить' }); if (await again.count()) { await again.first().click(); await page.waitForTimeout(3000) }; await shot(page, info, 'c9-retried'); log('retried', await page.getByRole('button', { name: 'Повторить' }).count())
})

test('forgotten password', async ({ browser }, info) => {
  phoneOnly(info)
  const { page } = await device(browser, info)
  await page.goto('/login'); await page.getByRole('button', { name: 'Создать аккаунт' }).first().click(); await shot(page, info, 'f1-register'); await page.getByRole('button', { name: 'Войти' }).first().click()
  await page.getByRole('button', { name: 'Забыли пароль?' }).click(); await page.locator('input[type=email]').fill('taras@example.com'); await shot(page, info, 'f2-forgot')
  await page.getByRole('button', { name: 'Отправить код' }).click(); await page.waitForTimeout(1500); await shot(page, info, 'f3-code')
  await page.locator('input[autocomplete="one-time-code"]').fill('000000'); await page.getByRole('button', { name: 'Подтвердить' }).click(); await page.waitForTimeout(1000); await shot(page, info, 'f4-wrong')
  await expect.soft(page.locator('input[autocomplete="new-password"]')).toHaveCount(0)
})

test('every record: add, edit, delete', async ({ browser }, info) => {
  test.setTimeout(120_000)
  const { ctx, page } = await device(browser, info, info.project.name === 'phone' ? 'nina' : 'oleg')
  const [one, two, three] = await books(ctx)
  const sheet = page.getByRole('dialog')
  const closeSheet = async () => { await page.keyboard.press('Escape'); await expect(sheet).toHaveCount(0) }
  await page.goto(`/book/${one!.id}`)
  // quotes
  await page.getByTestId('open-quotes').click(); await sheet.getByPlaceholder('Новая цитата').fill('Перша'); await sheet.getByRole('button', { name: 'Добавить' }).click()
  await sheet.getByPlaceholder('Новая цитата').fill('Друга'); await sheet.getByRole('button', { name: 'Добавить' }).click(); await expect.soft(page.getByTestId('quote')).toHaveCount(2)
  await page.getByTestId('quote').first().getByRole('button', { name: 'Изменить' }).click(); await shot(page, info, 'r1-quote-edit')
  await sheet.getByRole('textbox').fill('Змінена'); await sheet.getByRole('button', { name: 'Сохранить' }).click(); await page.waitForTimeout(600)
  await page.getByTestId('quote').last().getByRole('button', { name: 'Изменить' }).click(); await sheet.getByRole('button', { name: 'Удалить' }).click(); await page.waitForTimeout(600); await shot(page, info, 'r2-quote-deleted')
  log('quotes', info.project.name, JSON.stringify((await api(ctx, 'GET', '/quotes')).j)); await closeSheet()
  // tags
  await page.getByTestId('open-tags').click(); const name = sheet.getByRole('textbox').first()
  await name.fill('ніч'); await name.press('Enter'); await page.waitForTimeout(500); await name.fill('літо'); await name.press('Enter'); await page.waitForTimeout(700)
  await sheet.getByRole('button', { name: 'Изменить: ніч' }).click(); await sheet.getByRole('textbox').last().fill('ранок'); await sheet.getByRole('button', { name: 'Сохранить' }).click(); await page.waitForTimeout(600)
  await sheet.getByRole('button', { name: 'Изменить: літо' }).click(); await sheet.getByRole('button', { name: 'Удалить' }).click(); await page.waitForTimeout(800); await shot(page, info, 'r3-tags')
  log('tags', JSON.stringify((await api(ctx, 'GET', '/user/tags/all')).j)); await closeSheet()
  // rating, note, status off again
  await page.locator('button[aria-label*="4"]').first().click().catch((e) => log('rating', String(e).slice(0, 80)))
  await page.getByRole('button', { name: 'Прослушано', exact: true }).click(); await page.waitForTimeout(700); await shot(page, info, 'r4-done')
  await page.getByRole('button', { name: 'Прослушано', exact: true }).click(); await page.waitForTimeout(700); await shot(page, info, 'r5-status-off')
  log('status', JSON.stringify((await api(ctx, 'GET', `/books/${one!.id}`)).j).slice(0, 700))
  // collections
  await page.goto('/collections'); await page.getByRole('textbox', { name: 'Новая коллекция' }).fill('Зима'); await page.keyboard.press('Enter'); await page.waitForTimeout(900)
  if (!/collections\/.+/.test(page.url())) await page.getByTestId('collection').first().click()
  await page.getByRole('button', { name: 'Книги' }).click()
  for (const b of [one!, two!, three!]) { await sheet.getByRole('textbox').fill(b.title); await sheet.getByRole('checkbox').first().click(); await page.waitForTimeout(400) }
  await shot(page, info, 'r6-pick'); await sheet.getByRole('button', { name: 'Готово' }).click()
  await page.getByRole('button', { name: 'Порядок' }).click(); await shot(page, info, 'r7-order'); await sheet.getByRole('button', { name: /иже|вниз|Опустить|Переместить/ }).first().click(); await page.waitForTimeout(600); await closeSheet()
  await page.getByRole('button', { name: 'Убрать' }).last().click(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Изменить' }).click(); await page.getByRole('textbox').first().fill('Весна'); await page.getByRole('button', { name: 'Сохранить' }).click(); await page.waitForTimeout(800); await shot(page, info, 'r8-collection')
  log('collections', one!.id, two!.id, three!.id, JSON.stringify((await api(ctx, 'GET', '/collections')).j))
  await page.getByRole('button', { name: 'Изменить' }).click(); await page.getByRole('button', { name: 'Удалить' }).click(); await page.waitForTimeout(900); await shot(page, info, 'r9-collection-deleted')
  log('collections after delete', JSON.stringify((await api(ctx, 'GET', '/collections')).j))
  // history
  await page.goto('/history'); await expect.soft(page.getByTestId('history-entry').first()).toBeVisible(); const before = await page.getByTestId('history-entry').count()
  await page.getByRole('button', { name: 'Удалить' }).first().click(); await page.waitForTimeout(700); log('history one', before, await page.getByTestId('history-entry').count())
  page.on('dialog', (d) => (log('dialog', d.message()), d.accept()))
  await page.getByRole('button', { name: 'Очистить' }).click(); await page.waitForTimeout(900); await shot(page, info, 'r10-history-empty'); await page.reload(); await page.waitForTimeout(900); log('history all', await page.getByTestId('history-entry').count())
  // settings: name, password, e-mail, deletion
  await page.goto('/settings'); await page.getByRole('button', { name: 'Изменить' }).first().click(); await page.getByRole('textbox').first().fill('Нове ім’я'); await page.keyboard.press('Enter'); await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Сменить пароль' }).click(); await page.getByPlaceholder('Текущий пароль').fill('wrong-pass'); await page.getByPlaceholder('Новый пароль').fill('password-2'); await page.getByRole('button', { name: 'Сохранить' }).click(); await page.waitForTimeout(900); await shot(page, info, 'r11-password-wrong')
  await page.getByPlaceholder('Текущий пароль').fill('password-1'); await page.getByRole('button', { name: 'Сохранить' }).click(); await page.waitForTimeout(900); await shot(page, info, 'r12-password-changed')
  await page.getByRole('button', { name: 'Сменить email' }).click(); await shot(page, info, 'r13-email')
  log('me', JSON.stringify((await api(ctx, 'GET', '/auth/me')).j))
  await page.reload(); await page.getByRole('button', { name: 'Запросить удаление аккаунта' }).click(); await page.waitForTimeout(700); await shot(page, info, 'r14-delete-account')
})

test('a book of one’s own: rename, chapters, delete; search and filters', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const { page } = await device(browser, info)
  page.on('dialog', (d) => (log('dialog', d.message()), d.accept()))
  await page.goto('/upload?tab=local'); await page.locator('input[type=file][multiple]').setInputFiles([chapter('01.mp3'), chapter('02.mp3'), chapter('03.mp3')])
  await page.locator('input[type=text]').first().fill('Своя'); await page.getByRole('button', { name: /Добавить/ }).last().click(); await page.waitForURL(/book|my-library/); await page.waitForTimeout(1500)
  await page.goBack(); await page.waitForTimeout(700); if (!page.url().includes('/book/')) { await page.goto('/my-library'); await page.getByText('Своя').last().click() }
  await page.getByRole('button', { name: 'Изменить' }).first().click(); await page.waitForTimeout(400)
  await page.getByRole('dialog').locator('input[type=text]').nth(1).fill('Автор Свій'); await shot(page, info, 'o1-edit')
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить' }).click(); await page.waitForTimeout(900); await shot(page, info, 'o2-saved')
  await page.getByRole('button', { name: 'Изменить' }).first().click(); await page.getByRole('dialog').getByRole('button', { name: 'Удалить книгу' }).click(); await page.waitForTimeout(1200); await shot(page, info, 'o3-deleted'); log('deleted', page.url())
  await page.goto('/library'); await page.getByPlaceholder('Поиск').or(page.getByRole('searchbox')).first().fill('кобз'); await page.waitForTimeout(1200); await shot(page, info, 'o4-search')
  await page.getByPlaceholder('Поиск').or(page.getByRole('searchbox')).first().fill('щщщ'); await page.waitForTimeout(1200); await shot(page, info, 'o5-nothing')
})
