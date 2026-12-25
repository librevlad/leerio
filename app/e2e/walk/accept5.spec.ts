import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { mkdirSync, openSync } from 'fs'
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

const TARGET = process.env.TARGET!
const MAIL = 'anna@example.com'
mkdirSync(`/tmp/walk`, { recursive: true })
const log = (...x: unknown[]) => console.log('WALK', TARGET, ...x)
const env = (data: string) => ({ ...process.env, LEERIO_DATA: `/tmp/d/${TARGET}-${data}`, LEERIO_BOOKS: '/tmp/books', LEERIO_DEV: '1', JWT_SECRET: 'walk-secret-0123456789-0123456789-01', CORS_ORIGINS: 'http://localhost:8000' })
const at = (version: string) => `/tmp/v/${version}`
let server: ChildProcess | undefined
async function serve(version: string, data: string, person: string) {
  if (server) { const old = server; await new Promise((r) => { old.once('exit', r); old.kill('SIGKILL') }) }
  mkdirSync(`/tmp/d/${TARGET}-${data}`, { recursive: true })
  execFileSync('python', ['/tmp/person.py', person, MAIL], { cwd: at(version), env: env(data) })
  const out = openSync(`/tmp/out/server-${TARGET}.txt`, 'a')
  server = spawn('python', ['-m', 'uvicorn', 'server.api:app', '--port', '8000'], { cwd: at(version), env: env(data), stdio: ['ignore', out, out] })
  for (let i = 0; i < 100; i++) {
    if (await fetch('http://localhost:8000/api/config/constants').then((r) => r.ok).catch(() => false)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('no server')
}
test.afterAll(() => void server?.kill('SIGKILL'))

const call = (ctx: BrowserContext, method: string, path: string, data?: unknown) =>
  ctx.request.fetch('/api' + path, { method, data, headers: { 'X-Leerio-App': '2' } }).then(async (r) => { if (r.status() >= 400) log('API', r.status(), method, path); return r.json().catch(() => null) })
async function there(ctx: BrowserContext): Promise<Record<string, string>> {
  if (TARGET === 'new') {
    const { records } = await call(ctx, 'GET', '/user/records?' + ['notes', 'quotes', 'tags', 'collections', 'ratings'].map((k) => 'kinds=' + k).join('&'))
    return Object.fromEntries(Object.entries(records as Record<string, Record<string, { value?: unknown }>>).map(([k, rows]) => [k, JSON.stringify(Object.fromEntries(Object.entries(rows).filter(([, r]) => r.value !== undefined).map(([id, r]) => [id, r.value])))]))
  }
  const paths = { notes: '/user/notes/all', quotes: '/quotes', tags: '/user/tags/all', collections: '/collections', ratings: '/user/ratings/all' }
  const rows = await Promise.all(Object.entries(paths).map(async ([k, p]) => [k, JSON.stringify(await call(ctx, 'GET', p))]))
  return Object.fromEntries(rows)
}
/** Everything in the databases of the app on this device, what was put aside apart */
const held = (page: Page) => page.evaluate(async () => {
  const found: Record<string, string> = { screens: '', aside: '' }
  for (const { name } of await indexedDB.databases()) {
    if (!/notes|quotes|tags|collections|ratings|stash/.test(name!)) continue
    const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open(name!); q.onsuccess = () => r(q.result) })
    for (const s of Array.from(db.objectStoreNames)) {
      const rows = await new Promise<unknown[]>((r) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result) })
      found[/stash/.test(name!) ? 'aside' : 'screens'] += JSON.stringify(rows)
    }
    db.close()
  }
  return found
})
const WORDS = ['нотатка-стара', 'цитата-стара', 'тег-старий', 'Полиця-стара']
const has = (text: string) => WORDS.map((w) => (text.includes(w) ? '+' : 'LOST ' + w)).join(' ')
const all = (rows: Record<string, string>) => Object.values(rows).join()
const build = (page: Page) => page.evaluate(() => document.querySelector('script[src*="assets/index"]')?.getAttribute('src'))

async function device(browser: Browser, version = 'x') {
  const { baseURL, viewport, userAgent, isMobile, hasTouch, locale } = test.info().project.use
  const ctx = await browser.newContext({ baseURL, viewport, userAgent, isMobile, hasTouch, locale } as object)
  await ctx.addInitScript(() => { localStorage.setItem('leerio_onboarded', '1'); localStorage.setItem('apk-prompt-dismissed', '1') })
  const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => log(version, 'PAGEERROR', e.message.slice(0, 300)))
  return { ctx, page }
}
async function signIn(page: Page) {
  await page.goto('/login')
  await page.locator('input[type=email]').first().fill(MAIL)
  await page.locator('input[type=password]').first().fill('password-1')
  await page.locator('button[type=submit]').first().click()
  await expect(page).not.toHaveURL(/login/)
  await page.waitForTimeout(3000)
}
const look = async (page: Page, path: string, ms = 3000) => { await page.goto(path); await page.waitForTimeout(ms) }

for (const old of ['791a38b', '34cce6c', '9621bba', '389fb04']) for (const [name, id] of [['same number', 'anna'], ['another account', 'anna-2']] as const) {
  test(`A1: ${old} meets a new empty server, ${name}`, async ({ browser }) => {
    test.setTimeout(150_000)
    await serve(old, `${old}-${id}-before`, 'anna')
    const { ctx, page } = await device(browser, old)
    await signIn(page)
    const [book] = (await call(ctx, 'GET', '/books?sort=title')) as { id: string; title: string; author: string }[]
    const b = book!
    await call(ctx, 'PUT', `/books/${b.id}/notes`, { text: 'нотатка-стара' })
    await call(ctx, 'PUT', `/books/${b.id}/tags`, { tags: ['тег-старий'] })
    await call(ctx, 'POST', '/quotes', { text: 'цитата-стара', book: b.title, author: b.author, book_id: Number(b.id) })
    await call(ctx, 'POST', '/collections', { name: 'Полиця-стара', books: [Number(b.id)], description: '' })
    await call(ctx, 'PUT', `/user/rating/${b.id}`, { rating: 4 })
    for (const path of ['/library', `/book/${b.id}`, '/memory', '/collections', '/memory']) await look(page, path, 1800)
    const before = await held(page)
    log(old, name, 'on the device before the move:', has(before.screens!))
    const wasBuild = await build(page)
    await page.close()

    await serve(TARGET, `${old}-${id}-after`, id)
    for (const open of ['first', 'second', 'third']) {
      const next = await ctx.newPage(); next.setDefaultTimeout(10_000)
      await look(next, '/memory', 5000)
      const now = await held(next)
      log(old, name, open, 'opening,', (await build(next)) === wasBuild ? 'OLD build' : 'new build', '| screens:', has(now.screens!), '| aside:', has(now.aside!))
      if (open === 'first') await next.screenshot({ path: `/tmp/walk/${TARGET}-${old}-${id}-first.png` })
      await next.close()
    }
    const last = await ctx.newPage(); last.setDefaultTimeout(10_000)
    if (id !== 'anna') await signIn(last)
    await look(last, '/memory', 5000)
    await last.screenshot({ path: `/tmp/walk/${TARGET}-${old}-${id}-last.png` })
    const shown = await last.locator('main').innerText()
    log(old, name, 'END device:', has((await held(last)).screens!), '| server:', has(all(await there(ctx))), '| shown:', ['нотатка-стара', 'цитата-стара'].map((w) => shown.includes(w)).join())
    await ctx.close()
  })
}

test('A2: two devices come back in the same second', async ({ browser }) => {
  test.setTimeout(300_000)
  await serve(TARGET, 'together', 'anna')
  const one = await device(browser, 'one'), two = await device(browser, 'two')
  await signIn(one.page); await signIn(two.page)
  const books = (await call(one.ctx, 'GET', '/books?sort=title')) as { id: string; title: string; author: string }[]
  const sheet = (page: Page) => page.getByRole('dialog')
  const done = async (page: Page) => { await page.waitForTimeout(500); await page.keyboard.press('Escape'); await page.waitForTimeout(400) }
  async function note(page: Page, add: string) {
    await page.getByTestId('open-note').click()
    const field = sheet(page).getByRole('textbox'); const now = await field.inputValue()
    await field.fill(now ? `${now}\n${add}` : add); await sheet(page).getByRole('button', { name: 'Готово' }).click(); await page.waitForTimeout(500)
  }
  async function tag(page: Page, name: string) {
    await page.getByTestId('open-tags').click()
    const field = sheet(page).getByRole('textbox').first(); await field.fill(name); await field.press('Enter'); await done(page)
  }
  async function shelf(page: Page, id: string, name: string) {
    await look(page, `/book/${id}`, 900)
    await page.getByTestId('open-collections').click()
    await sheet(page).getByRole('checkbox', { name }).click(); await done(page)
  }
  const lost: Record<string, number> = {}
  const count = (what: string, ok: boolean) => (lost[what] = (lost[what] ?? 0) + (ok ? 0 : 1))
  for (let r = 0; r < 6; r++) {
    const [x, y1, y2] = [books[r]!, books[8 + r]!, books[16 + r]!]
    const name = `Полиця ${r}.`
    await look(one.page, `/book/${x.id}`, 900)
    await note(one.page, `початок${r}`); await tag(one.page, `спільний${r}.`)
    await one.page.getByTestId('open-quotes').click()
    await sheet(one.page).getByPlaceholder('Новая цитата').fill(`рядок${r}`); await sheet(one.page).getByRole('button', { name: 'Добавить' }).click(); await done(one.page)
    await one.page.getByTestId('open-collections').click()
    const field = sheet(one.page).getByRole('textbox').first(); await field.fill(name); await field.press('Enter'); await done(one.page)
    await one.page.waitForTimeout(1200)
    for (const [page, y] of [[one.page, y1], [two.page, y2]] as const) { await look(page, `/book/${y.id}`, 1500); await look(page, `/book/${x.id}`, 2000) }
    await Promise.all([one.ctx.setOffline(true), two.ctx.setOffline(true)])
    for (const [page, y, word] of [[one.page, y1, `телефон${r}`], [two.page, y2, `планшет${r}`]] as const) {
      await note(page, word); await tag(page, `${word}.`)
      await page.getByTestId('open-quotes').click()
      const quote = sheet(page).getByTestId('quote').first()
      await quote.getByRole('button', { name: 'Изменить' }).click()
      await quote.getByRole('textbox').fill(`рядок${r} ${word}`); await quote.getByRole('button', { name: 'Сохранить' }).click(); await done(page)
      await shelf(page, y.id, name)
    }
    await Promise.all([one.ctx.setOffline(false), two.ctx.setOffline(false)])
    await one.page.waitForTimeout(4000)
    for (const { page } of [one, two]) await look(page, `/book/${x.id}`, 2500)
    const s = await there(one.ctx)
    const words = [`телефон${r}`, `планшет${r}`]
    const inShelf = (id: string) => { const all = JSON.parse(s.collections!) as Record<string, { name: string; books: (number | string)[] }>; return Object.values(all).find((c) => c.name === name)!.books.map(String).includes(id) }
    const result = {
      note: words.every((w) => s.notes!.includes(w)), quote: words.every((w) => s.quotes!.includes(w)),
      tag: words.every((w) => s.tags!.includes(`${w}.`)), shelf: inShelf(y1.id) && inShelf(y2.id),
      devices: (await Promise.all([one, two].map(async ({ page }) => { const h = (await held(page)).screens!; return words.every((w) => h.split(w).length > 3) }))).every(Boolean),
    }
    for (const [k, ok] of Object.entries(result)) count(k, ok)
    log('A2 round', r, JSON.stringify(result))
  }
  await one.page.getByTestId('open-note').click(); await one.page.waitForTimeout(600); await one.page.screenshot({ path: `/tmp/walk/${TARGET}-together.png` })
  log('A2 LOST of 6 rounds:', JSON.stringify(lost))
})
