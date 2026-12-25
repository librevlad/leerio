/**
 * Anna signs out, Boris signs in on the same device: real screens and a real IndexedDB, with a
 * stand-in for the server that keeps the two accounts apart and records every write.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'

test.use({ storageState: { cookies: [], origins: [] } })

type Write = { account: string; what: string }

async function twoAccounts(page: Page): Promise<Write[]> {
  const writes: Write[] = []
  let session: string | null = null
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api/, '')
    const reply = (json: unknown, status = 200) => route.fulfill({ status, json })
    if (path === '/auth/login') {
      session = (request.postDataJSON() as { email: string }).email.split('@')[0]!
    } else if (path === '/auth/logout') {
      session = null
      return reply({ ok: true })
    }
    if (!session) return reply({ detail: 'Not authenticated' }, 401)
    if (path === '/auth/login' || path === '/auth/me') {
      return reply({ user_id: session, email: `${session}@example.com`, name: session, role: 'user', plan: 'free' })
    }
    if (request.method() !== 'GET') writes.push({ account: session, what: `${request.method()} ${path}` })
    const lists = ['/books', '/user/books', '/collections', '/quotes', '/user/tts']
    return reply(lists.includes(path) ? [] : {})
  })
  return writes
}

async function signIn(page: Page, who: string) {
  await page.goto('/login')
  await page.locator('input[type="email"]').fill(`${who}@example.com`)
  await page.locator('input[type="password"]').fill('password-1')
  await page.locator('button[type="submit"]:has-text("Войти")').click()
  await expect(page).toHaveURL(/\/library/)
}

async function signOut(page: Page) {
  await page.goto('/settings')
  await page.locator('main button:has-text("Выйти")').click()
  await expect(page).toHaveURL(/\/login/)
}

/** Progress and place as the app keeps them */
const onDevice = (page: Page, write?: { book: string; pct: number }) =>
  page.evaluate(async (put) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('leerio-progress')
      req.onupgradeneeded = () => req.result.createObjectStore('progress')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const store = db.transaction('progress', 'readwrite').objectStore('progress')
    if (put) {
      store.put(put.pct, put.book)
      const place = { track_index: 2, position: 55, updated: new Date().toISOString() }
      localStorage.setItem(`leerio_pos_${put.book}`, JSON.stringify(place))
    }
    const books = await new Promise<string[]>((resolve) => {
      const req = store.getAllKeys()
      req.onsuccess = () => resolve(req.result.map(String).sort())
    })
    db.close()
    return { books, place: localStorage.getItem('leerio_pos_7') !== null }
  }, write)

test('one person never receives the listening of another', async ({ page }) => {
  const writes = await twoAccounts(page)
  await page.addInitScript(() => localStorage.setItem('leerio_onboarded', '1'))

  await signIn(page, 'anna')
  await onDevice(page, { book: '7', pct: 40 })
  await onDevice(page, { book: 'fs:Kobzar', pct: 80 })
  await signOut(page)

  await signIn(page, 'boris')
  await page.waitForLoadState('networkidle')
  expect(await onDevice(page)).toEqual({ books: ['fs:Kobzar'], place: false })
  expect(writes.filter((w) => w.account === 'boris' && w.what.includes('/7'))).toEqual([])
  await signOut(page)

  await signIn(page, 'anna')
  await expect.poll(() => onDevice(page)).toEqual({ books: ['7', 'fs:Kobzar'], place: true })
  await expect.poll(() => writes).toContainEqual({ account: 'anna', what: 'PUT /books/7/progress' })
})

test('a sign-out without a connection holds after a restart', async ({ page }) => {
  await twoAccounts(page)
  await page.addInitScript(() => localStorage.setItem('leerio_onboarded', '1'))
  await signIn(page, 'anna')
  await onDevice(page, { book: '7', pct: 40 })

  // The server is out of reach, the page itself is not
  await page.route('**/api/auth/logout', (route) => route.abort())
  await signOut(page)
  await page.goto('/settings')
  await expect(page.getByText('Гость')).toBeVisible()
  expect(await onDevice(page)).toEqual({ books: [], place: false })

  await page.unroute('**/api/auth/logout')
  const told = page.waitForRequest('**/api/auth/logout')
  await page.reload()
  await told
  await expect(page.getByText('Гость')).toBeVisible()
})

test('a second window follows when the person changes in the first', async ({ page, context }) => {
  const writes = await twoAccounts(page)
  await page.addInitScript(() => localStorage.setItem('leerio_onboarded', '1'))
  await signIn(page, 'anna')
  const left = await context.newPage()
  await left.route('**/api/**', (route) => route.abort())
  await left.goto('/my-library')

  const reopened = left.waitForEvent('framenavigated')
  await signOut(page)
  await signIn(page, 'boris')
  await reopened
  await page.waitForLoadState('networkidle')
  expect(writes.filter((w) => w.account === 'boris' && w.what.includes('/7'))).toEqual([])
})
