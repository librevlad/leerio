/** Two people take turns on one device; the server is a stand-in that keeps each account apart. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

type Account = {
  progress: Record<string, number>
  status: Record<string, { status: string; updated: string }>
  bookmarks: Record<string, { id: number; track_index: number; position: number; note: string }[]>
}
let accounts: Record<string, Account>
let cookie: string | null
let bookmarkId = 0
const refused: string[] = []
/** No connection: every request fails */
let offline = false
/** Holds back the answers to the paths it matches, until `release` */
let slow: { path: RegExp; answers: (() => void)[] } | null = null

function server(url: string, init: RequestInit = {}): Response {
  const path = url.replace(/^.*\/api/, '')
  const method = init.method ?? 'GET'
  const body = init.body ? JSON.parse(String(init.body)) : {}
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
  if (path === '/auth/login') {
    cookie = body.email as string
    return json({ user_id: cookie, email: cookie, name: cookie, role: 'user' })
  }
  if (path === '/auth/logout') {
    cookie = null
    return json({ ok: true })
  }
  const named = (init.headers as Record<string, string>)?.['X-Leerio-Account']
  if (path === '/auth/reset-password') {
    cookie = body.email as string
    return json({ user_id: cookie, email: cookie, name: cookie, role: 'user' })
  }
  if (!cookie || named === 'guest') return json({}, 401)
  if (path === '/auth/me') return json({ user_id: cookie, email: cookie, name: cookie, role: 'user' })
  if (named && named !== cookie) {
    refused.push(`${method} ${path}`)
    return json({ detail: 'Account changed' }, 403)
  }
  const me = accounts[cookie]!
  const [, a, b, c] = path.split('/')
  if (path === '/progress')
    return json(Object.fromEntries(Object.entries(me.progress).map(([k, v]) => [k, { pct: v }])))
  if (path === '/user/book-status') return json(me.status)
  if (path === '/user/bookmarks/all') return json(me.bookmarks)
  if (path === '/user/settings') return json({ user_id: cookie, playback_speed: 1 })
  if (a === 'books' && c === 'progress' && method === 'PUT') me.progress[b!] = body.pct
  if (a === 'user' && b === 'book-status' && method === 'PUT') {
    me.status[c!] = { status: body.status, updated: new Date().toISOString() }
  }
  if (a === 'user' && b === 'bookmarks' && method === 'POST') {
    const row = { id: ++bookmarkId, track_index: body.track, position: body.time, note: body.note, created_at: '' }
    ;(me.bookmarks[c!] ??= []).push(row)
    return json(row)
  }
  return json(path === '/collections' || path === '/quotes' ? [] : {})
}

/** The app opened anew, as after a restart */
async function openApp() {
  vi.resetModules()
  const { useAuth } = await import('./useAuth')
  const { useSync } = await import('./useSync')
  const { useLocalData } = await import('./useLocalData')
  const { effectScope } = await import('vue')
  const auth = useAuth()
  effectScope().run(() => useSync())
  const settle = () => new Promise((r) => setTimeout(r, 20))
  return {
    auth,
    local: useLocalData(),
    settle,
    signIn: async (who: string) => {
      await auth.loginWithPassword(who, 'x')
      await settle()
    },
  }
}

const empty = (): Account => ({ progress: {}, status: {}, bookmarks: {} })
const bookmark = (track: number, time: number, note = '') => ({ track, time, note, ts: '2026-12-24' })

beforeEach(() => {
  clearAll()
  localStorage.clear()
  accounts = { anna: empty(), boris: empty() }
  cookie = null
  refused.length = 0
  offline = false
  slow = null
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (offline) throw new TypeError('Failed to fetch')
    const answer = server(url, init)
    const held = slow
    if (held?.path.test(url)) await new Promise<void>((resolve) => held.answers.push(resolve))
    return answer
  })
})

async function annaListens() {
  const app = await openApp()
  await app.signIn('anna')
  await app.local.setProgress('7', 40)
  await app.local.setBookStatus('7', 'reading')
  await app.local.addBookmark('7', bookmark(2, 55, 'Аннина'))
  localStorage.setItem(
    'leerio_pos_7',
    JSON.stringify({ track_index: 2, position: 55, updated: '2026-12-24T10:00:00Z' }),
  )
  localStorage.setItem('leerio_cache_/dashboard', '{}')
  await app.local.rememberBook({ id: '7', title: 'Кобзар', progress: 40 } as Book)
  // A book kept on the device is the device's
  await app.local.setProgress('fs:Kobzar', 80)
  localStorage.setItem('leerio_pos_fs:Kobzar', '{"track_index":1,"position":9}')
  return app
}

describe('two people on one device', () => {
  it('the second one gets nothing of the first, on the device or on the server', async () => {
    const app = await annaListens()
    await app.auth.logout()
    expect(localStorage.getItem('leerio_pos_7')).toBeNull()

    const next = await openApp()
    await next.signIn('boris')
    expect(accounts.boris).toEqual(empty())
    expect(await next.local.getAllProgress()).toEqual({ 'fs:Kobzar': 80 })
    expect(await next.local.getBookmarks('7')).toEqual([])
    expect(await next.local.getAllBookStatuses()).toEqual({})
    expect(await next.local.getKnownBooks()).toEqual([])
    expect(localStorage.getItem('leerio_pos_7')).toBeNull()
    expect(localStorage.getItem('leerio_cache_/dashboard')).toBeNull()
    expect(localStorage.getItem('leerio_pos_fs:Kobzar')).not.toBeNull()
  })

  it('the first one finds everything back, unsent changes reach their own account', async () => {
    const app = await annaListens()
    await app.auth.logout()
    const next = await openApp()
    await next.signIn('boris')
    await next.local.setProgress('9', 5)
    await next.auth.logout()

    const back = await openApp()
    await back.signIn('anna')
    expect(await back.local.getProgress('7')).toBe(40)
    expect(localStorage.getItem('leerio_pos_7')).toContain('55')
    expect(accounts.anna!.progress).toEqual({ '7': 40 })
    expect(accounts.anna!.bookmarks['7']!.map((b) => [b.track_index, b.position, b.note])).toEqual([[2, 55, 'Аннина']])
    expect(accounts.boris!.progress).toEqual({})
  })

  it('an expired session does not open the door either', async () => {
    await annaListens()
    cookie = null
    const next = await openApp()
    await next.auth.checkAuth()
    expect(next.auth.isLoggedIn.value).toBe(false)
    await next.signIn('boris')
    expect(accounts.boris).toEqual(empty())
    expect(await next.local.getProgress('7')).toBeUndefined()
    const push = vi.fn()
    next.auth.continueTo('/library', push)
    expect(push).not.toHaveBeenCalled() // reopened, not pushed: old screens hold Anna's books
  })

  it('a replacement killed half-way is finished on the next sign-in', async () => {
    const app = await annaListens()
    const { set, createStore } = await import('../test/idbMemory')
    const { readAccountData } = await import('./useLocalData')
    await set('anna', await readAccountData(), createStore('leerio-account-stash'))
    localStorage.setItem('leerio_data_switch', 'boris')
    void app
    const next = await openApp()
    await next.signIn('boris')
    expect(accounts.boris).toEqual(empty())
    await next.auth.logout()
    const back = await openApp()
    await back.signIn('anna')
    expect(await back.local.getProgress('7')).toBe(40)
  })

  it('a late request of the first window is refused for the second account', async () => {
    await annaListens()
    const { api } = await import('../api')
    cookie = 'boris' // another tab signed in
    await expect(api.setProgress('7', 41)).rejects.toThrow('403')
    expect(refused).toEqual(['PUT /books/7/progress'])
    expect(accounts.boris).toEqual(empty())
  })

  it("a guest's bookmarks join the account's, none is lost", async () => {
    accounts.anna!.bookmarks['7'] = [{ id: 100, track_index: 0, position: 5, note: 'с сервера' }]
    const app = await openApp()
    await app.local.addBookmark('7', bookmark(3, 30, 'гостя'))
    await app.signIn('anna')
    const notes = (await app.local.getBookmarks('7')).map((b) => b.note).sort()
    expect(notes).toEqual(['гостя', 'с сервера'])
    expect(accounts.anna!.bookmarks['7']!.map((b) => b.note).sort()).toEqual(notes)
  })
})

describe('the ways one person could still reach the data of another', () => {
  it('a sign-out made offline holds after a restart, and the server hears of it later', async () => {
    const app = await annaListens()
    offline = true
    await app.auth.logout()
    offline = false
    expect(cookie).toBe('anna') // the server does not know yet

    const { api } = await import('../api')
    await expect(api.getUserBooks()).rejects.toThrow('401') // this window is a guest's already

    offline = true
    const stillOffline = await openApp()
    expect(await stillOffline.auth.checkAuth()).toBe(false)
    offline = false
    const next = await openApp()
    expect(await next.auth.checkAuth()).toBe(false)
    expect(cookie).toBeNull()

    await next.signIn('boris')
    expect(accounts.boris).toEqual(empty())
    const again = await openApp()
    expect(await again.auth.checkAuth()).toBe(true)
    expect(again.auth.user.value?.user_id).toBe('boris')
  })

  it('a window left open does not write into the data of the next person', async () => {
    const left = await annaListens()
    const { useOfflineQueue } = await import('./useOfflineQueue')
    const leftQueue = useOfflineQueue()
    const { api: leftApi } = await import('../api')

    const other = await openApp()
    await other.auth.checkAuth()
    await other.auth.logout()
    await other.signIn('boris')

    await expect(left.local.setProgress('7', 84)).rejects.toThrow('session')
    await expect(left.local.addBookmark('7', bookmark(1, 1))).rejects.toThrow('session')
    await expect(leftApi.setProgress('7', 84)).rejects.toThrow('session')
    leftQueue.enqueue('PUT', '/api/books/7/progress', { pct: 84 })
    await other.auth.checkAuth()
    const { useOfflineQueue: queueOfOther } = await import('./useOfflineQueue')
    await queueOfOther().replay()
    expect(accounts.boris).toEqual(empty())
    expect(await other.local.getProgress('7')).toBeUndefined()
  })

  it('a window left open opens anew when another one changes the person', async () => {
    await annaListens()
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    localStorage.setItem('leerio_data_owner', 'boris')
    window.dispatchEvent(new StorageEvent('storage', { key: 'leerio_data_owner' }))
    expect(reload).toHaveBeenCalled()
  })

  it('an answer that comes after the sign-out is not written for the next one', async () => {
    accounts.anna!.progress = { '7': 40 }
    accounts.anna!.status = { '7': { status: 'reading', updated: '2026-12-24T10:00:00Z' } }
    slow = { path: /progress|book-status|bookmarks|logout/, answers: [] }
    const { answers } = slow
    const app = await openApp()
    await app.signIn('anna')
    expect(answers.length).toBeGreaterThan(0)
    const late = answers.splice(0)
    const leaving = app.auth.logout()
    await app.settle()
    // The server is slow with the sign-out too: the window still waits for it
    late.forEach((release) => release())
    await app.settle()
    slow = null
    answers.forEach((release) => release())
    await leaving
    expect(await app.local.getAllProgress()).toEqual({})
    expect(await app.local.getAllBookStatuses()).toEqual({})
    const next = await openApp()
    await next.signIn('boris')
    expect(accounts.boris).toEqual(empty())
  })

  it('someone who signed out in an earlier version is not taken for a guest', async () => {
    const app = await annaListens()
    await app.local.setSettings({ user_id: 'anna' } as never)
    localStorage.removeItem('leerio_data_owner')
    localStorage.removeItem('leerio_user')
    cookie = null
    const next = await openApp()
    await next.signIn('boris')
    expect(accounts.boris).toEqual(empty())
    await next.auth.logout()
    const back = await openApp()
    await back.signIn('anna')
    expect(await back.local.getProgress('7')).toBe(40)
  })

  it('what was put aside is still there after a stop in the middle of the return', async () => {
    const app = await annaListens()
    await app.auth.logout()
    const { set, get, createStore } = await import('../test/idbMemory')
    const stash = createStore('leerio-account-stash')
    const saved = await get('anna', stash)
    const back = await openApp()
    await back.signIn('anna')
    // Killed right after the owner was marked: nothing was brought back yet
    await back.local.setRecord('notes', '7', '')
    const { clearAccountData } = await import('./useLocalData')
    await clearAccountData()
    await set('anna', saved, stash)
    const again = await openApp()
    await again.auth.checkAuth()
    expect(await again.local.getProgress('7')).toBe(40)
    await again.auth.logout()
    const last = await openApp()
    await last.signIn('anna')
    expect((await last.local.getBookmarks('7')).map((b) => b.note)).toEqual(['Аннина'])
  })

  it('a password reset signs in at once, and the data of the last person goes aside', async () => {
    await annaListens()
    cookie = null
    const next = await openApp()
    await next.auth.checkAuth()
    await next.auth.resetPassword('boris', '123456', 'new-password')
    await next.settle()
    expect(next.auth.user.value?.user_id).toBe('boris')
    expect(await next.local.getProgress('7')).toBeUndefined()
    expect(accounts.boris).toEqual(empty())
  })

  it('the speed of a book and the last book played are personal too', async () => {
    const app = await annaListens()
    localStorage.setItem('leerio_book_rate_7', '2')
    localStorage.setItem('leerio_last_played', JSON.stringify({ id: '7' }))
    await app.auth.logout()
    const next = await openApp()
    await next.signIn('boris')
    expect(localStorage.getItem('leerio_book_rate_7')).toBeNull()
    localStorage.setItem('leerio_last_played', JSON.stringify({ id: 'fs:Kobzar' }))
    await next.auth.logout()
    const back = await openApp()
    await back.signIn('anna')
    expect(localStorage.getItem('leerio_book_rate_7')).toBe('2')
    expect(JSON.parse(localStorage.getItem('leerio_last_played')!)).toEqual({ id: '7' })
  })
})
