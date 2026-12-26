import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { mkdirSync, openSync } from 'fs'
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

const TARGET = process.env.TARGET!
const OLD = process.env.OLD!
const MAIL = 'anna@example.com'
mkdirSync(`/tmp/walk`, { recursive: true })
const log = (...x: unknown[]) => console.log('WALK', TARGET, ...x)
let library = '/tmp/books'
const env = (data: string) => ({ ...process.env, LEERIO_DATA: `/tmp/d/${TARGET}-${data}`, LEERIO_BOOKS: library, LEERIO_DEV: '1', JWT_SECRET: 'walk-secret-0123456789-0123456789-01', CORS_ORIGINS: 'http://localhost:8000' })
const at = (version: string) => `/tmp/v/${version}`
let server: ChildProcess | undefined
async function serve(version: string, data: string, person: string, numbersOf = '') {
  if (server) { const old = server; await new Promise((r) => { old.once('exit', r); old.kill('SIGKILL') }) }
  mkdirSync(`/tmp/d/${TARGET}-${data}`, { recursive: true })
  execFileSync('python', ['/tmp/person.py', person, MAIL], { cwd: at(version), env: env(data) })
  if (numbersOf) log('numbers', execFileSync('python', ['/tmp/swap_ids.py', `/tmp/d/${TARGET}-${numbersOf}/leerio.db`], { cwd: at(version), env: env(data) }).toString().trim())
  const out = openSync(`/tmp/out/server-${TARGET}-${OLD}.txt`, 'a')
  server = spawn('python', ['-m', 'uvicorn', 'server.api:app', '--port', '8000'], { cwd: at(version), env: env(data), stdio: ['ignore', out, out] })
  for (let i = 0; i < 100; i++) {
    if (await fetch('http://localhost:8000/api/config/constants').then((r) => r.ok).catch(() => false)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('no server')
}
test.afterAll(() => void server?.kill('SIGKILL'))

const call = (ctx: BrowserContext, method: string, path: string, data?: unknown, more: Record<string, string> = {}) =>
  ctx.request.fetch('/api' + path, { method, data, headers: { 'X-Leerio-App': TARGET === 'new' ? '4' : '3', ...more } }).then(async (r) => { if (r.status() >= 400) log('API', r.status(), method, path); return r.json().catch(() => null) })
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
  await expect(page).not.toHaveURL(/login/).catch(async () => { await page.screenshot({ path: `/tmp/walk/${TARGET}-${OLD}-signin.png` }); throw new Error('no sign-in') })
  await page.waitForTimeout(3000)
}
const look = async (page: Page, path: string, ms = 3000) => { await page.goto(path); await page.waitForTimeout(ms) }

type Row = { id: string; title: string; category?: string }
const A = { word: 'перша', stars: 5, chapter: 2, second: 12 }, B = { word: 'третя', stars: 2, chapter: 1, second: 7 }
/** Everything on the device by the number of its book */
const held = (page: Page) => page.evaluate(async () => {
  const found: Record<string, [string, unknown][]> = {}
  for (const [name, store] of [['leerio-notes', 'notes'], ['leerio-tags', 'tags'], ['leerio-ratings', 'ratings'], ['leerio-quotes', 'quotes'], ['leerio-collections', 'collections'], ['leerio-position', 'position']] as const) {
    const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open(name); q.onupgradeneeded = () => void q.result.createObjectStore(store); q.onsuccess = () => r(q.result) })
    const all = (what: 'getAll' | 'getAllKeys') => new Promise<unknown[]>((r) => { const q = db.transaction(store).objectStore(store)[what](); q.onsuccess = () => r(q.result as unknown[]) })
    const keys = await all('getAllKeys'), rows = await all('getAll')
    found[store] = rows.map((row, i) => [String(keys[i]), row])
    db.close()
  }
  found.places = Object.keys(localStorage).filter((k) => k.startsWith('leerio_pos_')).map((k) => [k.slice(11), JSON.parse(localStorage.getItem(k)!)])
  return found
})
const named = ({ id, title, category = '' }: Row) => (id === 'absent' ? id : `${category}/${title}`)
/** The records that are not at their own book */
async function verdict(page: Page, books: Row[], a: Row, b: Row) {
  const title = (id: string) => (id.startsWith('was:') ? 'absent' : books.filter((x) => x.id === id).map(named)[0]) ?? `?${id}`
  const h = await held(page)
  const bad: string[] = []
  const see = (kind: string, id: string, own: Row | undefined, what: string) => { if (!own || title(id) !== named(own)) bad.push(`${kind} «${what}» at ${title(id)}`) }
  const by = (text: string) => (text.includes(A.word) && text.includes(B.word) ? undefined : text.includes(A.word) ? a : b)
  for (const kind of ['notes', 'tags'] as const) { for (const [id, v] of h[kind] ?? []) see(kind, id, by(JSON.stringify(v)), JSON.stringify(v)); if ((h[kind] ?? []).length < 2) bad.push(`${kind}: only ${(h[kind] ?? []).length}`) }
  for (const [id, v] of h.ratings ?? []) see('rating', id, v === A.stars ? a : v === B.stars ? b : undefined, String(v))
  if ((h.ratings ?? []).length < 2) bad.push(`ratings: only ${(h.ratings ?? []).length}`)
  for (const [, q] of (h.quotes ?? []) as [string, { text: string; bookId?: string }][]) see('quote', String(q.bookId), by(q.text), q.text)
  for (const [, c] of (h.collections ?? []) as [string, { name: string; books: string[] }][]) for (const id of c.books) see('shelf', String(id), by(c.name), c.name)
  for (const [id, p] of (h.places ?? []) as [string, { track_index: number; position: number }][]) { const own = p.track_index === A.chapter ? a : p.track_index === B.chapter ? b : undefined; see('place', id, own, `${p.track_index} ${Math.round(p.position)}`) }
  if ((h.places ?? []).length < 2) bad.push(`places: only ${(h.places ?? []).length}`)
  return bad
}

const CASES = [
  ['anna', '/library', 'swap'], ['anna', '/book/1', 'swap'], ['anna', '/book/3', 'swap'], ['anna', '/my-library', 'swap'],
  ['guest', '/book/1', 'swap'], ['guest', '/library', 'swap'], ['anna-2', '/book/3', 'swap'], ['anna', '/library', 'fresh'], ['guest', '/book/1', 'fresh'],
  ['tab', '/library', 'swap'],
] as const
async function saying(ctx: BrowserContext): Promise<Record<string, string>> {
  if (OLD !== '4fe1d8f') return { 'X-Leerio-App': '2' }
  return { 'X-Leerio-App': '3', 'X-Leerio-Server': (await call(ctx, 'GET', '/catalog')).server }
}
/** The same is said about both books by an earlier version */
async function write(ctx: BrowserContext, page: Page, a: Row, b: Row, guest: boolean) {
  const old = await saying(ctx)
  const records = ['8822d77', '4fe1d8f'].includes(OLD)
  await look(page, '/library', 2500)
  if (!guest) {
    const { server } = records ? await call(ctx, 'GET', '/user/records?kinds=notes', undefined, old) : { server: '' }
    const ts = new Date().toISOString()
    const mark = () => [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, '0')).join('')
    for (const [x, s] of [[a, A], [b, B]] as const) {
      if (records) {
        const write = (kind: string, k: string, value: unknown) => ({ kind, key: k, expected: null, value, mark: mark() })
        await call(ctx, 'POST', '/user/records', { server, writes: [write('notes', x.id, s.word), write('tags', x.id, [s.word]), write('ratings', x.id, s.stars), write('quotes', mark(), { text: `цитата ${s.word}`, book: x.title, author: '', book_id: Number(x.id), ts }), write('collections', mark(), { name: `Полиця ${s.word}`, description: '', books: [Number(x.id)], ts })] }, old)
      } else {
        await call(ctx, 'PUT', `/books/${x.id}/notes`, { text: s.word }); await call(ctx, 'PUT', `/books/${x.id}/tags`, { tags: [s.word] })
        await call(ctx, 'POST', '/quotes', { text: `цитата ${s.word}`, book: x.title, author: '', book_id: Number(x.id) })
        await call(ctx, 'POST', '/collections', { name: `Полиця ${s.word}`, books: [Number(x.id)], description: '' }); await call(ctx, 'PUT', `/user/rating/${x.id}`, { rating: s.stars })
      }
    }
  } else {
    const rows = ([[a, A], [b, B]] as const).flatMap(([{ id }, s]) => [['leerio-notes', 'notes', id, s.word], ['leerio-tags', 'tags', id, [s.word]], ['leerio-ratings', 'ratings', id, s.stars]] as [string, string, string, unknown][])
    await page.evaluate(async (rows) => {
      for (const [name, store, id, value] of rows) await new Promise<void>((done) => { const q = indexedDB.open(name); q.onupgradeneeded = () => void q.result.createObjectStore(store); q.onsuccess = () => { const t = q.result.transaction(store, 'readwrite'); t.objectStore(store).put(value, id); t.oncomplete = () => { q.result.close(); done() } } })
    }, rows)
  }
  for (const p of ['/library', `/book/${a.id}`, `/book/${b.id}`, '/memory', '/collections']) await look(page, p, 1800)
  const places = [[a.id, a.title, A.chapter, A.second], [b.id, b.title, B.chapter, B.second]] as [string, string, number, number][]
  await page.evaluate((places) => { for (const [id, title, track_index, position] of places) { localStorage.setItem(`leerio_pos_${id}`, JSON.stringify({ track_index, position, updated: new Date().toISOString() })); localStorage.setItem('leerio_last_played', JSON.stringify({ id, title, author: '' })) } }, places)
}

test.beforeEach(() => void (library = '/tmp/books'))
for (const [who, path, numbers] of CASES) {
  if (TARGET !== 'new' || OLD === '4fe1d8f') continue
  test(`${OLD}, ${who}, ${path} first, ${numbers} numbers`, async ({ browser }) => {
    test.setTimeout(150_000)
    const key = `${OLD}-${who}-${path.slice(1).replace('/', '')}-${numbers}`
    await serve(OLD, `${key}-before`, 'anna')
    const { ctx, page } = await device(browser, OLD)
    if (who !== 'guest') await signIn(page)
    const old = { 'X-Leerio-App': '2' }
    const list = (await call(ctx, 'GET', '/books?sort=title', undefined, old)) as Row[]
    const [a, b] = ['1', '3'].map((id) => list.find((x) => x.id === id)!) as [Row, Row]
    await write(ctx, page, a, b, who === 'guest')
    log(key, 'BEFORE', JSON.stringify(await verdict(page, list, a, b)))
    const wasBuild = await build(page)
    // An open window of the earlier build, with its last book in the player
    if (who === 'tab') { await look(page, '/book/3', 2500); await page.route(/\/api\/books/, (r) => r.continue()) }
    else await page.close()

    await serve(TARGET, `${key}-after`, who === 'anna-2' ? who : 'anna', numbers === 'swap' ? `${key}-before` : '')
    await ctx.route(/\/api\/(books|catalog)(\?|$)/, async (r) => { await new Promise((ok) => setTimeout(ok, 400)); await r.continue() })
    for (const [i, p] of [path, path, '/library', '/my-library'].entries()) {
      const next = await ctx.newPage(); next.setDefaultTimeout(10_000)
      await look(next, p, 5000)
      log(key, p, (await build(next)) === wasBuild ? 'OLD build' : 'new build', '→', new URL(next.url()).pathname)
      if (i < 2) await next.screenshot({ path: `/tmp/walk/${TARGET}-${key}-${i}.png` })
      await next.close()
    }
    if (who === 'tab') { log(key, 'the open window has the', (await build(page).catch(() => '')) === wasBuild ? 'OLD build' : 'new build', page.url()); await page.close() }
    const last = await ctx.newPage(); last.setDefaultTimeout(10_000)
    if (who === 'anna-2') await signIn(last)
    await look(last, '/library', 4000); await look(last, '/memory', 3000)
    const catalog = (TARGET === 'new' ? await call(ctx, 'GET', '/catalog') : { server: '', books: await call(ctx, 'GET', '/books') }) as { server: string; books: Row[] }
    const [a2, b2] = [a, b].map((x) => catalog.books.find(({ title }) => title === x.title)!) as [Row, Row]
    const bad = await verdict(last, catalog.books, a2, b2)
    const there: string[] = []
    if (who !== 'guest') {
      const { records } = await call(ctx, 'GET', '/user/records?kinds=notes&kinds=ratings&kinds=tags', undefined, { 'X-Leerio-Server': catalog.server })
      for (const [x, s] of [[a2, A], [b2, B]] as const) if (records.notes[x.id]?.value !== s.word || records.ratings[x.id]?.value !== s.stars || JSON.stringify(records.tags[x.id]?.value) !== JSON.stringify([s.word])) there.push(`${s.word}: ${JSON.stringify([records.notes[x.id]?.value, records.ratings[x.id]?.value, records.tags[x.id]?.value])}`)
    }
    await look(last, `/book/${a2.id}`, 2500); await last.screenshot({ path: `/tmp/walk/${TARGET}-${key}-last.png` })
    log(key, bad.length || there.length ? 'BAD' : 'OK', '| device:', JSON.stringify(bad), '| server:', JSON.stringify(there))
    await ctx.close()
  })
}

// Two folders of one name in two categories; the next server has one of the two books, the one after it both
for (const [who, path] of [['anna', '/library'], ['guest', '/library'], ['anna', 'second'], ['anna', '/my-library']] as const) {
  test(`${OLD}, ${who}, ${path} first, twin folders`, async ({ browser }) => {
    test.setTimeout(170_000)
    const key = `${OLD}-${who}-${path.replace('/', '')}-twin`
    library = '/tmp/twin-one'
    await serve(OLD, `${key}-before`, 'anna')
    const { ctx, page } = await device(browser, OLD)
    if (who === 'anna') await signIn(page)
    const list = (await call(ctx, 'GET', '/books?sort=title', undefined, await saying(ctx))) as Row[]
    const [a, b] = list.filter(({ title }) => title.includes('Двойник')).sort((x, y) => (x.category! < y.category! ? -1 : 1)) as [Row, Row]
    await write(ctx, page, a, b, who === 'guest')
    const before = await verdict(page, list, a, b)
    log(key, 'BEFORE', JSON.stringify([named(a), named(b)]), JSON.stringify(before))
    await page.close()

    for (const stage of ['one of two', 'both']) {
      library = stage === 'both' ? '/tmp/twin-one' : '/tmp/twin-two'
      await serve(TARGET, `${key}-${stage === 'both' ? 'third' : 'second'}`, 'anna')
      const { books, server } = (await call(ctx, 'GET', '/catalog')) as { server: string; books: Row[] }
      const [a2, b2] = [a, b].map((x) => books.find((y) => named(x) === named(y)))
      for (const p of [path === 'second' ? `/book/${b.id}` : path, '/library', '/my-library', '/library']) {
        const next = await ctx.newPage(); next.setDefaultTimeout(10_000)
        await look(next, p, 4500); await next.close()
      }
      const last = await ctx.newPage(); last.setDefaultTimeout(10_000)
      let loads = 0
      last.on('load', () => loads++)
      await look(last, '/library', 4000)
      const bad = (await verdict(last, books, a2 ?? { id: 'absent', title: '' }, b2!)).filter((x) => !before.includes(x))
      const there: string[] = []
      if (who === 'anna') {
        const { records } = await call(ctx, 'GET', '/user/records?kinds=notes&kinds=ratings', undefined, { 'X-Leerio-Server': server })
        for (const [x, s] of [[a2, A], [b2, B]] as const) {
          if (!x) continue
          const [note, stars] = [records.notes[x.id]?.value, records.ratings[x.id]?.value]
          if (note !== s.word || (stars !== s.stars && !before.includes('ratings: only 0'))) there.push(`${s.word}: ${JSON.stringify([note, stars])}`)
        }
        if (Object.keys(records.notes).length !== (a2 ? 2 : 1)) there.push(`notes: ${JSON.stringify(records.notes)}`)
      }
      if (loads > 1) bad.push(`opened ${loads} times`)
      await look(last, `/book/${b2!.id}`, 2500); await last.screenshot({ path: `/tmp/walk/${TARGET}-${key}-${stage === 'both' ? 2 : 1}.png` })
      log(key, `(${stage})`.replace(/ /g, '-'), bad.length || there.length ? 'BAD' : 'OK', '| device:', JSON.stringify(bad), '| server:', JSON.stringify(there))
      await last.close()
    }
    await ctx.close()
  })
}
