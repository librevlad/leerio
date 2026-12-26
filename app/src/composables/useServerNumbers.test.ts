/**
 * Whatever is kept about a book stays with that book, by whatever numbers the servers know their books. The app runs
 * with its real requests; the server answers in any order, and is another one from some moment on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAll, createStore, storage } from '../test/idbMemory'
import { fakeServer } from '../test/server'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

type Catalog = {
  name: string
  numbers: Record<string, string>
  accounts: Record<string, ReturnType<typeof fakeServer>>
}
const NAMES = ['Кобзар', 'Вий', 'Кайдаш', 'Мойсей', 'Тигролови']
/** Two lie in folders of one name in two categories, two in folders the library shows as one */
const PLACES: Record<string, [string, string, string]> = {
  Кобзар: ['Поезія', 'Двійник', 'Поезія/Двійник'],
  Вий: ['Проза', 'Двійник', 'Проза/Двійник'],
  Кайдаш: ['Проза', 'Дубль', 'Проза/Дубль'],
  Мойсей: ['Проза', 'Дубль', 'books/Дубль'],
  Тигролови: ['Проза', 'Тигролови', 'Проза/Тигролови'],
}
const bookOf = (name: string, id: string) => {
  const [category, folder, key] = PLACES[name]!
  return { id, title: name, author: name, folder, category, key } as Book
}

let server: Catalog
let cookie: string | null
let online: boolean
/** Answers wait so many turns */
let delay: (path: string) => number
let reloads: number
/** Every write the server has taken: its text names the book it is about */
let strangers: string[]
/** The server is of an earlier version */
let earlier: boolean

function serverOf(name: string, numbers: Record<string, string>): Catalog {
  const accounts = { anna: fakeServer(name), boris: fakeServer(name) }
  for (const { settings } of Object.values(accounts)) settings.books = Object.values(numbers).map(Number)
  return { name, numbers, accounts }
}
const nameOf = (id: string, at = server) => Object.entries(at.numbers).find(([, number]) => number === id)?.[0]
const catalogOf = (at: Catalog) => Object.entries(at.numbers).map(([name, id]) => bookOf(name, id))

/** The server and what its numbers mean */
const said = ({ name, numbers }: Catalog) => `${name}.${Object.entries(numbers).sort().join()}`

async function answer(url: string, init: RequestInit = {}): Promise<Response> {
  const at = server
  const [path, query] = url.replace(/^.*\/api/, '').split('?') as [string, string?]
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
  const headers = (init.headers ?? {}) as Record<string, string>
  if (path === '/catalog') return earlier ? json({}, 404) : json({ server: said(at), books: catalogOf(at) })
  if (path === '/auth/login') cookie = (JSON.parse(String(init.body)) as { email: string }).email
  if (path === '/auth/logout') cookie = null
  if (path.startsWith('/auth/accounts/')) return json({ exists: true, deleted: false })
  if (path.startsWith('/auth/')) return cookie ? json({ user_id: cookie, email: cookie, name: cookie }) : json({}, 401)
  if (!earlier && 'X-Leerio-Server' in headers && headers['X-Leerio-Server'] !== said(at))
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

const clearStore = (name: string) => createStore(name).clear()

const turn = () => new Promise((r) => setTimeout(r, 0))
async function turns(n: number) {
  for (let i = 0; i < n; i++) await turn()
}

async function openApp() {
  vi.resetModules()
  const { useAuth } = await import('./useAuth')
  const { useSync } = await import('./useSync')
  const { useBooks } = await import('./useBooks')
  const { useLocalData } = await import('./useLocalData')
  const { syncRecords, useRecords } = await import('./useRecords')
  const numbers = await import('./useServerNumbers')
  const { effectScope } = await import('vue')
  const { ownDataInPlace } = await import('../utils/sessionAccount')
  effectScope().run(() => useSync())
  const local = useLocalData()
  const records = useRecords()
  const quiet = () => {}
  /** The book under this number as the app sees it: from the server, or as it was last seen */
  async function open(id: string): Promise<Book | undefined> {
    if (id.startsWith('was:')) return local.getSeenBook(id)
    try {
      return await numbers.openBook(id)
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

/** Each record is about the book whose name it holds. Returns the names found, by the kind of record */
async function inPlace(app: App) {
  const found: Record<string, string[]> = {}
  const seen = new Map((await app.local.getKnownBooks()).map(({ id, title }) => [id, title]))
  /** What the number means here: by the catalog of the server, or by the name of a book it does not have */
  const means = (id: string) => (id.startsWith('was:') ? seen.get(id) : nameOf(id))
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
function inPlaceThere(person: string, at = server) {
  const { notes, ratings, tags, quotes, bookmarks, collections } = at.accounts[person]!.data
  const seen = [
    ...Object.entries(notes),
    ...Object.entries(tags).map(([id, list]) => [id, list.join()]),
    ...Object.entries(ratings).map(([id, n]) => [id, NAMES[n - 1]!]),
    ...quotes.flatMap(({ book_id, text }) => (book_id ? [[String(book_id), text]] : [])),
    ...bookmarks.map(({ book_id, note }) => [String(book_id), note]),
    ...collections.flatMap(({ books, name }) => books.map((id) => [String(id), name])),
  ] as [string, string][]
  // A quote may be of a book the server does not have
  for (const [id, text] of seen.filter(([id]) => nameOf(id, at)))
    expect(
      NAMES.filter((name) => text.includes(name)),
      `${at.name} ${JSON.stringify(at.numbers)} ${id}: ${text}`,
    ).toEqual([nameOf(id, at)])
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
  earlier = false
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

/** From one server to the next, the catalog taken twice on each */
async function goThrough(...servers: Record<string, string>[]) {
  for (const [i, numbers] of servers.entries()) {
    server = serverOf(`next ${i}`, numbers)
    for (let twice = 0; twice < 2; twice++) await (await start((app) => [app.catalog()])).sync()
    await turns(10)
    const found = await inPlace(await start())
    expect(found.notes!.sort()).toEqual(['Вий', 'Кобзар'])
    expect(found.ratings!.sort()).toEqual(['Вий', 'Кобзар'])
    inPlaceThere('anna')
    expect(Object.keys(server.accounts.anna!.data.notes).sort()).toEqual(Object.values(numbers).sort())
  }
}
async function writesAboutBoth(person: string | null = 'anna') {
  server = serverOf('one', { Кобзар: '1', Вий: '2' })
  const app = await start()
  if (person) await app.auth.loginWithPassword(person, 'x')
  await app.catalog()
  for (const id of ['1', '2']) await write(app, (await app.open(id))!)
  await app.sync()
}

describe('two folders of one name in two categories', () => {
  it('a server that has one of them gives it nothing of the other, which waits for its own', async () => {
    await writesAboutBoth()
    await goThrough({ Вий: '7' }, { Вий: '7', Кобзар: '3' }, { Кобзар: '7' }, { Кобзар: '2', Вий: '1' })
  })

  it('a server that has none at first, then both', async () => {
    await writesAboutBoth()
    await goThrough({}, { Вий: '1', Кобзар: '2' })
  })

  it('books of an earlier version, of which no more than the category and the folder is known', async () => {
    await writesAboutBoth()
    const meta = createStore('leerio-books-meta')
    for (const [key, value] of [...meta]) {
      const plain = (book: Book) => ({ ...book, key: undefined })
      meta.set(key, Array.isArray(value) ? value.map(plain) : plain(value as Book))
    }
    localStorage.removeItem('leerio_server')
    await goThrough({ Вий: '1' }, { Вий: '1', Кобзар: '2' })
  })
})

it('two books the library shows under one folder: it opens, once, and each keeps its own', async () => {
  server = serverOf('one', { Кайдаш: '1', Мойсей: '2' })
  const app = await start((a) => [a.catalog()])
  for (const id of ['1', '2']) await write(app, (await app.open(id))!)
  await app.catalog()
  expect(reloads).toBe(0)
  for (const numbers of [{ Мойсей: '1' }, { Кайдаш: '2', Мойсей: '1' }]) {
    server = serverOf(`next ${Object.keys(numbers).length}`, numbers as Record<string, string>)
    const found = await inPlace(await start((a) => [a.catalog()]))
    expect(found.notes!.sort()).toEqual(['Кайдаш', 'Мойсей'])
  }
})

it('without a connection a book opens by its new number, though it was opened by the former one only', async () => {
  await annaWrites()
  server = serverOf('two', SWAPPED)
  await start((app) => [app.catalog()])
  online = false
  expect((await (await openApp()).local.getSeenBook('3'))?.title).toBe('Кобзар')
})

it('an earlier version kept the catalog among the answers of the server only', async () => {
  await annaWrites()
  clearStore('leerio-books-meta')
  localStorage.removeItem('leerio_server')
  const kept = { data: catalogOf(server), ts: 0, ttl: 1 }
  localStorage.setItem('leerio_cache_/books_sort_title', JSON.stringify(kept))
  server = serverOf('two', SWAPPED)
  const found = await inPlace(await start((app) => [app.catalog()]))
  expect(found.notes).toHaveLength(2)
})

it('and what it knew of a book is not lost while the server lacks it', async () => {
  await writesAboutBoth()
  clearStore('leerio-books-meta')
  localStorage.removeItem('leerio_server')
  const kept = { data: catalogOf(server).map((book) => ({ ...book, key: undefined })), ts: 0, ttl: 1 }
  localStorage.setItem('leerio_cache_/books_sort_title', JSON.stringify(kept))
  for (const numbers of [{ Вий: '7' }, { Вий: '7', Кобзар: '9' }] as Record<string, string>[]) {
    server = serverOf(`next ${Object.keys(numbers).length}`, numbers)
    for (let twice = 0; twice < 2; twice++) await (await start((app) => [app.catalog()])).sync()
  }
  expect((await inPlace(await start())).notes).toHaveLength(2)
  expect(Object.keys(server.accounts.anna!.data.notes).sort()).toEqual(['7', '9'])
})

it('a storage that refuses does not take the server away', async () => {
  server = serverOf('one', THREE)
  const app = await openApp()
  storage.beforeWrite = () => Promise.reject(new DOMException('', 'InvalidStateError'))
  expect((await app.open('1'))?.title).toBe('Кобзар')
  await app.catalog()
  expect(localStorage.getItem('leerio_server')).toBeNull()
  storage.beforeWrite = undefined
  await (await start()).open('1')
  expect(localStorage.getItem('leerio_server')).not.toBeNull()
})

it('another window, of an earlier version too, writes nothing by the former numbers', async () => {
  await annaWrites()
  const open = await start()
  const seen = (await open.open('3'))!
  server = serverOf('two', SWAPPED)
  const app = await start()
  open.listen(seen)
  await expect(open.records.saveBookRecord('notes', '3', 'Кайдаш, далі')).rejects.toThrow()
  await inPlace(app)
  // What an earlier version goes by
  expect(localStorage.getItem('leerio_data_owner')).not.toBe('anna')
  await app.auth.logout()
  expect(Object.keys(await app.local.getRecords('notes'))).toEqual([])
  const next = await start()
  await next.auth.loginWithPassword('anna', 'x')
  await turns(20)
  expect(Object.keys((await inPlace(next)).notes ?? {})).toHaveLength(2)
})

it(
  'any servers, any order: servers change, answers are late, the app is killed, people take turns',
  { timeout: 120_000 },
  async () => {
    let seed = 0
    const roll = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n)
    /** Numbers from 1 to 7, taken by some of the books in any order */
    function numbers(all = false) {
      const free = [1, 2, 3, 4, 5, 6, 7].map(String)
      const some = NAMES.filter(() => all || roll(5))
      return Object.fromEntries(some.map((name) => [name, free.splice(roll(free.length), 1)[0]!]))
    }
    const rounds = Number(import.meta.env.VITE_ROUNDS ?? 15)
    const first = Number(import.meta.env.VITE_SEED ?? 0)
    for (let round = first; round < first + rounds; round++) {
      seed = round * 7919 + 1
      const history: string[] = [`round ${round}`]
      clearAll()
      localStorage.clear()
      cookie = null
      online = true
      delay = () => 0
      storage.beforeWrite = undefined
      server = serverOf(`${round}-first`, numbers(true))
      const servers = [server]
      const written: string[] = []
      let app = await start((a) => [a.catalog()])
      for (let step = 0; step < 16; step++) {
        const what = roll(9)
        history.push(
          ['server', 'catalog', 'person', 'offline', 'killed', 'earlier server', 'opened', 'book', 'book'][what]!,
        )
        if (what === 0) {
          server = roll(4)
            ? serverOf(roll(5) ? `${round}-${step}` : server.name, numbers())
            : servers[roll(servers.length)]!
          if (!servers.includes(server)) servers.push(server)
        } else if (what === 1) await app.catalog()
        else if (what === 2) {
          online = true
          if (cookie) await app.auth.logout()
          else await app.auth.loginWithPassword(roll(2) ? 'anna' : 'boris', 'x').catch(() => {})
        } else if (what === 3) online = !online
        else if (what === 4) {
          let left = roll(120)
          storage.beforeWrite = () => (left-- > 0 ? undefined : new Promise(() => {}))
          void openApp().then((a) => Promise.allSettled([a.auth.checkAuth(), a.catalog(), a.resume()]))
          await turns(40)
          storage.beforeWrite = undefined
        } else if (what === 5) {
          earlier = true
          await start((a) => [a.catalog()])
          earlier = false
        }
        delay = (url) => (roll(3) ? 0 : roll(url.includes('catalog') ? 14 : 8))
        if (what < 7 || !roll(3)) app = await start((a) => (roll(2) ? [a.catalog()] : []))
        if (what > 5) {
          const books = [...(await app.local.getBooks())]
          const seen = books[roll(books.length || 1)]
          const book = seen && (await app.open(seen.id))
          const word = `-${step};`
          if (book) {
            app.listen(book)
            await write(app, book, word).then(
              () => written.push(book.title + word),
              () => history.push('refused'),
            )
          }
          await turns(roll(12))
        }
      }
      delay = () => 0
      online = true
      history.push('the end')
      const last = serverOf(`${round}-last`, numbers(true))
      servers.push((server = last))
      const texts: string[] = []
      const say = () => history.join(', ')
      for (const person of [null, 'anna', 'boris']) {
        app = await start()
        if (cookie !== person && cookie) await app.auth.logout()
        if (person && cookie !== person) await app.auth.loginWithPassword(person, 'x').catch(() => {})
        app = await start((a) => [a.catalog()])
        await app.sync()
        await turns(5)
        await inPlace(app).catch((e: Error) => {
          throw new Error(`${say()}: ${e.message}`)
        })
        const notes = Object.values(await app.local.getRecords('notes')).join()
        texts.push(notes)
        const quotes = (await app.local.getQuotes()).map(({ text }) => text).join()
        for (const word of written) if (notes.includes(word)) expect(quotes, say()).toContain(word)
        if (!person) continue
        for (const word of written)
          if (notes.includes(word))
            expect(Object.values(server.accounts[person]!.data.notes).join(), say()).toContain(word)
      }
      for (const word of written) expect(texts.join(), say()).toContain(word)
      for (const at of servers) for (const person of ['anna', 'boris']) inPlaceThere(person, at)
      expect(strangers, say()).toEqual([])
    }
  },
)
