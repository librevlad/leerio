/**
 * Whatever is kept about a book stays with that book, by whatever numbers the servers know their books. The app runs
 * with its real requests; the server answers in any order, and is another one from some moment on.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { clearAll, storage } from '../test/idbMemory'
import { fakeServer } from '../test/server'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

type Catalog = {
  name: string
  numbers: Record<string, string>
  accounts: Record<string, ReturnType<typeof fakeServer>>
}
const NAMES = ['Кобзар', 'Вий', 'Кайдаш', 'Мойсей', 'Тигролови']
const bookOf = (name: string, id: string) =>
  ({ id, title: name, author: name, folder: `${name} - ${name}`, category: 'К' }) as Book

let server: Catalog
let cookie: string | null
let online: boolean
/** Answers wait so many turns */
let delay: (path: string) => number
let reloads: number
/** Every write the server has taken: its text names the book it is about */
let strangers: string[]
/** Dealing with a server of an earlier version, or as an earlier version of the app */
let earlier: 'server' | null

function serverOf(name: string, numbers: Record<string, string>): Catalog {
  const accounts = { anna: fakeServer(name), boris: fakeServer(name) }
  for (const { settings } of Object.values(accounts)) settings.books = Object.values(numbers).map(Number)
  return { name, numbers, accounts }
}
const nameOf = (id: string, at = server) => Object.entries(at.numbers).find(([, number]) => number === id)?.[0]
const catalogOf = (at: Catalog) => Object.entries(at.numbers).map(([name, id]) => bookOf(name, id))

async function answer(url: string, init: RequestInit = {}): Promise<Response> {
  const at = server
  const [path, query] = url.replace(/^.*\/api/, '').split('?') as [string, string?]
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
  const headers = (init.headers ?? {}) as Record<string, string>
  if (path === '/catalog') return earlier === 'server' ? json({}, 404) : json({ server: at.name, books: catalogOf(at) })
  if (path === '/auth/login') cookie = (JSON.parse(String(init.body)) as { email: string }).email
  if (path === '/auth/logout') cookie = null
  if (path.startsWith('/auth/accounts/')) return json({ exists: true, deleted: false })
  if (path.startsWith('/auth/')) return cookie ? json({ user_id: cookie, email: cookie, name: cookie }) : json({}, 401)
  if (!earlier && 'X-Leerio-Server' in headers && headers['X-Leerio-Server'] !== at.name)
    return json({ detail: 'Another server' }, 412)
  if (path === '/books') return json(catalogOf(at))
  const [, id, rest] = /^\/books\/(\d+)(.*)$/.exec(path) ?? []
  if (id) {
    const name = nameOf(id, at)
    if (!name) return json({}, 404)
    if (rest === '/playback' && init.method === 'PUT') {
      const { filename } = JSON.parse(String(init.body)) as { filename: string }
      if (filename !== name) strangers.push(`place ${filename} → ${name}`)
    }
    return json(rest ? { ok: true } : bookOf(name, id))
  }
  if (!cookie || (headers['X-Leerio-Account'] ?? cookie) !== cookie) return json({}, 401)
  const { api } = at.accounts[cookie]!
  if (path !== '/user/records') return json({})
  if (init.method !== 'POST') return json(await api.getRecords(new URLSearchParams(query).getAll('kinds')))
  return json(await api.writeRecords(JSON.parse(String(init.body)) as never))
}

const turn = () => new Promise((r) => setTimeout(r, 0))
async function turns(n: number) {
  for (let i = 0; i < n; i++) await turn()
}

async function openApp() {
  vi.resetModules()
  const { useAuth } = await import('./useAuth')
  const { useSync } = await import('./useSync')
  const { useBooks } = await import('./useBooks')
  const { isServerBook, useLocalData } = await import('./useLocalData')
  const { syncRecords, useRecords } = await import('./useRecords')
  const { api } = await import('../api')
  // An earlier version of the app remembers a book in the storage itself
  const numbers = (await import('./useServerNumbers').catch(() => null)) as {
    rememberBook: (b: Book) => Promise<unknown>
  } | null
  const { effectScope } = await import('vue')
  const { ownDataInPlace } = await import('../utils/sessionAccount')
  effectScope().run(() => useSync())
  const local = useLocalData()
  const records = useRecords()
  const rememberBook = numbers?.rememberBook ?? (local.rememberBook as (b: Book) => Promise<unknown>)
  const quiet = () => {}
  /** The book under this number as the app sees it: from the server, or as it was last seen */
  async function open(id: string): Promise<Book | undefined> {
    if (id.startsWith('was:')) return local.getSeenBook(id)
    try {
      const fresh = await api.getBook(id)
      void rememberBook(fresh).catch(quiet)
      return fresh
    } catch {
      return (await local.getBooks()).find((b) => b.id === id) ?? local.getSeenBook(id)
    }
  }
  /** As the player does it: every second, without asking anyone */
  function listen(book: Book) {
    if (!ownDataInPlace()) return
    const place = { track_index: 1, position: 5, filename: book.title, updated: new Date().toISOString() }
    localStorage.setItem(`leerio_pos_${book.id}`, JSON.stringify(place))
    localStorage.setItem('leerio_last_played', JSON.stringify({ id: book.id, title: book.title }))
    void local.setPosition(book.id, place).catch(quiet)
  }
  const app = {
    auth: useAuth(),
    local,
    records,
    open,
    listen,
    isServerBook,
    sync: () => syncRecords(),
    catalog: () => useBooks().load(),
    /** The last book is opened at the start, and its place is written down */
    async resume() {
      const { id } = JSON.parse(localStorage.getItem('leerio_last_played') ?? '{}') as { id?: string }
      const book = id && (await open(id))
      if (book) listen(book)
    },
  }
  return app
}
type App = Awaited<ReturnType<typeof openApp>>

/** Opened, and opened anew as many times as the app asks for it */
async function start(first?: (app: App) => Promise<unknown>[]): Promise<App> {
  for (let i = 0; i < 6; i++) {
    const before = reloads
    const app = await openApp()
    await Promise.allSettled([app.auth.checkAuth(), app.resume(), ...(first?.(app) ?? [])])
    await turns(30)
    if (reloads === before) return app
  }
  throw new Error('It opens anew for ever')
}

async function write(app: App, book: Book, word = '') {
  const { id, title } = book
  const text = `${title}${word}`
  const note = (await app.records.getBookRecord('notes', id)) ?? ''
  await app.records.saveBookRecord('notes', id, `${note}\n${text}`.trim(), note)
  await app.records.saveBookRecord('ratings', id, NAMES.indexOf(title) + 1)
  await app.records.saveBookRecord('tags', id, [title])
  await app.records.addQuote({ text, book: title, author: '', ts: '', bookId: id })
  await app.records.addBookmark({
    bookId: id,
    track: 1,
    time: 5 + (await app.local.storedMarks()).length,
    note: text,
    ts: '',
  })
  const [shelf] = (await app.records.getCollections()).filter(({ name }) => name === title)
  if (!shelf) await app.records.addCollection(title, [id])
}

/** What the number means here: by the catalog of the server, or by the name of a book it does not have */
const means = (id: string) => (id.startsWith('was:') ? id.slice(4).split(' - ')[0] : nameOf(id))

/** Each record is about the book whose name it holds. Returns the names found, by the kind of record */
async function inPlace(app: App) {
  const found: Record<string, string[]> = {}
  const see = (kind: string, id: string, text: string) => {
    const names = NAMES.filter((name) => text.includes(name))
    expect(names, `${kind} of ${means(id)} (${id}): ${text}`).toEqual([means(id)])
    ;(found[kind] ??= []).push(names[0]!)
  }
  for (const [id, note] of Object.entries(await app.local.getRecords('notes'))) see('notes', id, note)
  for (const [id, tags] of Object.entries(await app.local.getRecords('tags'))) see('tags', id, tags.join())
  for (const [id, n] of Object.entries(await app.local.getRecords('ratings'))) see('ratings', id, NAMES[n - 1]!)
  for (const { bookId, note } of await app.local.storedMarks()) see('bookmarks', bookId, note)
  for (const { bookId, text } of await app.local.getQuotes()) see('quotes', bookId!, text)
  for (const { name, books } of await app.local.getCollections()) for (const id of books) see('shelves', id, name)
  for (const [id, { filename }] of Object.entries(await app.local.getPositions())) see('places', id, filename!)
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('leerio_pos_')) see('last places', key.slice(11), localStorage.getItem(key)!)
  }
  const last = JSON.parse(localStorage.getItem('leerio_last_played') ?? 'null') as { id: string; title: string } | null
  if (last) see('last played', last.id, last.title)
  return found
}
function inPlaceThere(person: string) {
  const { notes, ratings, tags, quotes, bookmarks, collections } = server.accounts[person]!.data
  const seen = [
    ...Object.entries(notes),
    ...Object.entries(tags).map(([id, list]) => [id, list.join()]),
    ...Object.entries(ratings).map(([id, n]) => [id, NAMES[n - 1]!]),
    ...quotes.flatMap(({ book_id, text }) => (book_id ? [[String(book_id), text]] : [])),
    ...bookmarks.map(({ book_id, note }) => [String(book_id), note]),
    ...collections.flatMap(({ books, name }) => books.map((id) => [String(id), name])),
  ] as [string, string][]
  for (const [id, text] of seen)
    expect(
      NAMES.filter((name) => text.includes(name)),
      text,
    ).toEqual([nameOf(id)])
}

beforeEach(() => {
  vi.unstubAllGlobals()
  storage.beforeWrite = undefined
  clearAll()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  cookie = null
  online = true
  delay = () => 0
  reloads = 0
  strangers = []
  earlier = null
  vi.spyOn(window.location, 'reload').mockImplementation(() => void reloads++)
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    await turns(delay(url))
    if (!online) throw new TypeError('Failed to fetch')
    const res = await answer(url, init)
    await turns(delay(url))
    return res
  })
})

const THREE = { Кобзар: '1', Вий: '2', Кайдаш: '3' }
const SWAPPED = { Кобзар: '3', Вий: '2', Кайдаш: '1' }

async function annaWrites(person: string | null = 'anna') {
  server = serverOf('one', THREE)
  const app = await start()
  if (person) await app.auth.loginWithPassword(person, 'x')
  await app.catalog()
  for (const id of ['1', '3']) {
    const book = (await app.open(id))!
    await write(app, book)
    app.listen(book)
  }
  await app.sync()
  await turns(10)
}

const FIRST: Record<string, (app: App) => Promise<unknown>[]> = {
  'one book': (app) => [app.open('1')],
  'the other book': (app) => [app.open('3')],
  'the catalog': (app) => [app.catalog()],
  'the catalog after one book': (app) => [app.open('1'), app.catalog()],
  'both books and the catalog': (app) => [app.open('3'), app.open('1'), app.catalog()],
  nothing: () => [],
}
for (const person of ['anna', null]) {
  for (const [first, open] of Object.entries(FIRST)) {
    it(`two books have swapped their numbers, ${person ?? 'a guest'} opens ${first} first`, async () => {
      await annaWrites(person)
      const accounts = server.accounts
      server = serverOf('two', SWAPPED)
      delay = (url) => (url.endsWith('/books') || url.endsWith('/catalog') ? 12 : url.endsWith('/auth/me') ? 4 : 0)
      const app = await start(open)
      await app.catalog()
      await app.sync()
      await turns(10)
      const found = await inPlace(app)
      const both = ['Кайдаш', 'Кобзар']
      for (const [kind, names] of Object.entries(found))
        if (kind !== 'last played') expect(names.sort(), kind).toEqual(both)
      inPlaceThere('anna')
      expect(strangers).toEqual([])
      if (person) expect(Object.keys(server.accounts.anna!.data.notes).sort()).toEqual(['1', '3'])

      // And back again
      server = { ...serverOf('one', THREE), accounts }
      await inPlace(await start(open))
      inPlaceThere('anna')
    })
  }
}
