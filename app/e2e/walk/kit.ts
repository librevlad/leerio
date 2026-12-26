import { readFileSync, mkdirSync } from 'fs'
import { test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
mkdirSync('/tmp/walk', { recursive: true })
export const people = () => JSON.parse(readFileSync('/tmp/people.json', 'utf8'))
export const minute = () => readFileSync('/tmp/minute.mp3')
export const log = (...x: unknown[]) => console.log('WALK', ...x)
export function watch(page: Page, name: string) {
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && log(name, m.type(), m.text().slice(0, 200)))
  page.on('pageerror', (e) => log(name, 'PAGEERROR', e.message.slice(0, 300)))
  page.on('response', (r) => r.status() >= 400 && log(name, r.status(), r.request().method(), new URL(r.url()).pathname))
}
export const shot = async (page: Page, info: TestInfo, name: string) => {
  await page.waitForTimeout(500)
  await page.screenshot({ path: `/tmp/walk/${info.project.name}-${name}.png` })
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  if (wide > 1) log('OVERFLOW', info.project.name, name, wide)
}
export async function device(browser: Browser, info: TestInfo, who?: string, name = who ?? 'guest'): Promise<{ ctx: BrowserContext; page: Page }> {
  const { baseURL, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, locale, timezoneId } = info.project.use
  const ctx = await browser.newContext({ baseURL, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, locale, timezoneId, acceptDownloads: true } as object)
  if (who) await ctx.addCookies([people()[who]])
  await ctx.addInitScript(() => { localStorage.setItem('leerio_onboarded', '1'); localStorage.setItem('apk-prompt-dismissed', '1') })
  const page = await ctx.newPage(); page.setDefaultTimeout(8000); watch(page, `${info.project.name}/${name}`)
  return { ctx, page }
}
export const phoneOnly = (info: TestInfo) => test.skip(info.project.name !== 'phone')
const numbers = (ctx: BrowserContext) => ctx.request.fetch('/api/catalog').then(async (r) => ((await r.json()) as { server: string }).server)
const raw = async (ctx: BrowserContext, method: string, path: string, data?: unknown) => ctx.request.fetch('/api' + path, { method, data, headers: { 'X-Leerio-App': '4', 'X-Leerio-Server': await numbers(ctx) } }).then(async (r) => ({ s: r.status(), j: await r.json().catch(() => null) }))
const KINDS: Record<string, string> = { '/user/notes/all': 'notes', '/user/tags/all': 'tags', '/user/ratings/all': 'ratings', '/user/book-status': 'statuses', '/user/bookmarks/all': 'bookmarks', '/quotes': 'quotes', '/collections': 'collections' }
async function write(ctx: BrowserContext, kind: string, key: string, value: unknown) {
  const { j } = await raw(ctx, 'GET', `/user/records?kinds=${kind}`)
  return raw(ctx, 'POST', '/user/records', { server: j.server, writes: [{ kind, key, expected: j.records[kind][key]?.rev ?? null, mark: Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12), value }] })
}
/** The addresses the walk was written with, over the records of now */
export async function api(ctx: BrowserContext, method: string, path: string, data?: unknown) {
  const kind = KINDS[path]
  if (kind && method === 'GET') {
    const { s, j } = await raw(ctx, 'GET', `/user/records?kinds=${kind}`)
    const rows = Object.entries((j?.records?.[kind] ?? {}) as Record<string, { value?: unknown }>).filter(([, r]) => r.value !== undefined)
    return { s, j: /^\/(quotes|collections)$/.test(path) ? rows.map(([uid, r]) => ({ uid, ...(r.value as object) })) : Object.fromEntries(rows.map(([id, r]) => [id, kind === 'ratings' ? { rating: r.value } : kind === 'statuses' ? { status: r.value } : r.value])) } as { s: number; j: any }
  }
  if (kind && method === 'POST') return write(ctx, kind, 'w' + Math.random().toString(16).slice(2), data)
  const own = /^\/books\/(\d+)\/(notes|tags)$/.exec(path)
  if (own && method === 'PUT') return write(ctx, own[2]!, own[1]!, own[2] === 'tags' ? (data as { tags: string[] }).tags : (data as { text: string }).text)
  const single = /^\/user\/(rating|book-status)\/(\d+)$/.exec(path)
  if (single && method === 'PUT') return write(ctx, single[1] === 'rating' ? 'ratings' : 'statuses', single[2]!, Object.values(data as object)[0])
  return raw(ctx, method, path, data)
}
export const chapter = (n: string) => ({ name: n, mimeType: 'audio/mpeg', buffer: minute() })
export const books = async (ctx: BrowserContext) => (await api(ctx, 'GET', '/books?sort=title')).j as { id: string; title: string }[]

