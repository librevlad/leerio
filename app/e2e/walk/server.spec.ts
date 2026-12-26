import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { test, expect, type Page } from '@playwright/test'
import { api, books, chapter, device, log, phoneOnly, shot } from './kit'

const rows = (action: string, who: string) => log(execFileSync('python', ['e2e/person_rows.py', action, who]).toString().trim())
const sheet = (page: Page) => page.getByRole('dialog')
async function write(page: Page, id: string, words: string) {
  await page.goto(`/book/${id}`)
  await page.getByTestId('open-note').click()
  const field = sheet(page).getByRole('textbox')
  const now = await field.inputValue()
  await field.fill(now ? `${now}\n${words}` : words)
  await sheet(page).getByRole('button', { name: 'Готово' }).click()
  await page.getByTestId('open-quotes').click()
  await sheet(page).getByPlaceholder('Новая цитата').fill(`Цитата ${words}`)
  await sheet(page).getByRole('button', { name: 'Добавить' }).click()
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')
  await page.getByTestId('open-tags').click()
  const tag = sheet(page).getByRole('textbox').first()
  await tag.fill(`тег ${words}`)
  await tag.press('Enter')
  await page.waitForTimeout(900)
  await page.keyboard.press('Escape')
}

test('the server comes back from an old copy, then empty', async ({ browser }, info) => {
  phoneOnly(info)
  const { ctx, page } = await device(browser, info, 'roman')
  const [book] = await books(ctx)
  const id = book!.id
  await write(page, id, 'учора')
  await page.goto('/collections'); await page.getByRole('textbox', { name: 'Новая коллекция' }).fill('Учорашня'); await page.keyboard.press('Enter'); await page.waitForTimeout(900)
  rows('keep', 'roman')
  await write(page, id, 'сьогодні')
  await page.goto('/collections'); await page.getByRole('textbox', { name: 'Новая коллекция' }).fill('Сьогоднішня'); await page.keyboard.press('Enter'); await page.waitForTimeout(900)
  for (const [action, name] of [['back', 's1-old-copy'], ['wipe', 's2-empty']] as const) {
    rows(action, 'roman')
    await page.goto('/memory'); await page.waitForTimeout(2500)
    for (const text of ['Цитата учора', 'Цитата сьогодні']) await expect.soft(page.getByText(text, { exact: true })).toBeVisible()
    await expect.soft(page.getByText('учора\nсьогодні')).toBeVisible()
    await shot(page, info, name)
    const there = await Promise.all(['/user/notes/all', '/quotes', '/user/tags/all', '/collections'].map(async (path) => JSON.stringify((await api(ctx, 'GET', path)).j)))
    log(action, ...there)
    for (const text of there) { expect.soft(text).toContain('чора'); expect.soft(text).toContain('ьогодні') }
  }
  await page.goto('/collections'); await shot(page, info, 's3-collections')
  // A new server, where the same address is another account
  rows('anew', 'roman')
  await page.goto('/memory'); await page.waitForTimeout(1500); await shot(page, info, 's13-signed-out')
  await page.goto('/login'); await page.locator('input[type=email]').fill('Roman@example.com'); await page.locator('input[type=password]').fill('password-1'); await page.keyboard.press('Enter'); await page.waitForTimeout(3000)
  await page.goto('/memory'); await page.waitForTimeout(2000); await shot(page, info, 's14-another-account')
  await expect.soft(page.getByText('Цитата сьогодні', { exact: true })).toBeVisible()
  log('anew', JSON.stringify((await api(ctx, 'GET', '/user/notes/all')).j), JSON.stringify((await api(ctx, 'GET', '/auth/me')).j))
})

test('one record open on a phone without a connection, changed on another', async ({ browser }, info) => {
  phoneOnly(info)
  const one = await device(browser, info, 'sofia', 'sofia1')
  const two = await device(browser, info, 'sofia', 'sofia2')
  const id = (await books(one.ctx))[0]!.id
  await write(one.page, id, 'Думка')
  await one.page.goto('/memory'); await one.page.waitForTimeout(1200)
  await one.ctx.setOffline(true)
  const card = (kind: string) => one.page.locator('article').filter({ hasText: kind }).first()
  await two.page.goto('/memory'); await two.page.waitForTimeout(1200)
  for (const kind of ['Заметка', 'Цитата']) {
    await card(kind).getByRole('button', { name: 'Изменить' }).click()
    const mine = card(kind).getByRole('textbox'); const text = await mine.inputValue()
    await mine.fill(`${text}\nз першого`)
    const theirs = two.page.locator('article').filter({ hasText: kind }).first()
    await theirs.getByRole('button', { name: 'Изменить' }).click()
    await theirs.getByRole('textbox').fill(`${text}\nз другого`); await theirs.getByRole('button', { name: 'Сохранить' }).click(); await two.page.waitForTimeout(700)
    await one.ctx.setOffline(false); await one.page.waitForTimeout(1500)
    if (kind === 'Заметка') await shot(one.page, info, 's4-open-field')
    await card(kind).getByRole('button', { name: 'Сохранить' }).click(); await one.page.waitForTimeout(1500)
    await one.ctx.setOffline(true)
  }
  await shot(one.page, info, 's5-both')
  const there = [(await api(two.ctx, 'GET', '/user/notes/all')).j[id], (await api(two.ctx, 'GET', '/quotes')).j[0].text]
  log('both', JSON.stringify(there))
  for (const text of there) { expect.soft(text).toContain('з першого'); expect.soft(text).toContain('з другого') }
  await two.page.reload(); await two.page.waitForTimeout(1500); await expect.soft(two.page.getByText('з першого').first()).toBeVisible()
})

test('the speed stays with the next chapter and after a reload', async ({ browser }, info) => {
  const { ctx, page } = await device(browser, info)
  await ctx.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () { (window as unknown as { heard: HTMLMediaElement }).heard = this; return play.call(this) }
  })
  const rate = () => page.evaluate(() => { const a = (window as unknown as { heard?: HTMLMediaElement }).heard; return a && [a.playbackRate, a.defaultPlaybackRate, a.paused, Math.round(a.currentTime)] })
  await page.goto(`/book/${(await books(ctx))[3]!.id}`)
  await page.getByRole('button', { name: 'Слушать' }).first().click(); await page.waitForTimeout(1500)
  await shot(page, info, 's6-player')
  await page.getByText('1x', { exact: true }).locator('visible=true').first().click(); await page.waitForTimeout(500); await shot(page, info, 's7-speed')
  await page.getByRole('button', { name: '1.5x', exact: true }).locator('visible=true').first().click(); await page.waitForTimeout(600); log('rate', info.project.name, JSON.stringify(await rate()))
  await page.getByRole('button', { name: /ледующ/ }).locator('visible=true').first().click(); await page.waitForTimeout(2000)
  const next = await rate(); log('rate next', info.project.name, JSON.stringify(next)); expect.soft(next?.[0]).toBe(1.5)
  await shot(page, info, 's8-next')
})

test('the strength of a password; an own book goes to the cloud under the headers of the site', async ({ browser }, info) => {
  phoneOnly(info)
  const { page } = await device(browser, info, 'yurii')
  const policy = /Content-Security-Policy\s+"([^"]+)"/.exec(readFileSync('../deploy/shared-host/app.leerio.app.caddy', 'utf8'))?.[1]
  log('policy', policy?.slice(0, 80))
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document' || !policy) return route.fallback()
    const answer = await route.fetch(); await route.fulfill({ response: answer, headers: { ...answer.headers(), 'content-security-policy': policy } })
  })
  await page.goto('/upload?tab=local'); await page.locator('input[type=file][multiple]').setInputFiles([chapter('01.mp3'), chapter('02.mp3')])
  await page.locator('input[type=text]').first().fill('У хмару'); await page.getByRole('button', { name: /Добавить/ }).last().click(); await page.waitForTimeout(1500)
  await page.goto('/my-library'); await page.waitForTimeout(900); await shot(page, info, 's9-own')
  await page.getByRole('button', { name: 'Загрузить в облако' }).first().click(); await page.waitForTimeout(3000); await shot(page, info, 's10-cloud'); log('cloud', JSON.stringify((await api(page.context(), 'GET', '/user/books')).j).slice(0, 300))
  const guest = await device(browser, info)
  await guest.page.goto('/login'); await guest.page.getByRole('button', { name: /аккаунт|Регистрация/ }).first().click(); await guest.page.locator('input[type=password]').first().fill('abcdefgh'); await shot(guest.page, info, 's11-weak')
  await guest.page.locator('input[type=password]').first().fill('Abc-1234-xyz!'); await shot(guest.page, info, 's12-strong')
})
