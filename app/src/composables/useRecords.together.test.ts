/** Two devices of one person that come back online in the same second: each has read before the other has written. */
import { beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { anotherDevice, clearAll } from '../test/idbMemory'
import { shareLocks } from '../test/locks'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(true) }) }))
const online = ref(true)
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }), onReconnectPermanent: vi.fn() }))
const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
vi.mock('../api', () => ({ api: server.api }))
const writeRecords = server.api.writeRecords.getMockImplementation()!

async function openApp() {
  vi.resetModules()
  const { syncRecords, useRecords } = await import('./useRecords')
  const { useLocalData } = await import('./useLocalData')
  return { sync: () => syncRecords(), records: useRecords(), local: useLocalData() }
}
type App = Awaited<ReturnType<typeof openApp>>

let phone: App
let tablet: App
/** Its storage is in place of the phone's while something is done on it, and the other way round */
let other = anotherDevice()

beforeEach(async () => {
  clearAll()
  server.reset()
  online.value = true
  other = anotherDevice()
  phone = await openApp()
  tablet = await openApp()
  server.api.writeRecords.mockImplementation(writeRecords)
})

/** Before the next write of one device arrives, the other one does all of its sync */
function meetHalfway(second: () => Promise<unknown>) {
  server.api.writeRecords.mockImplementationOnce(async (body) => {
    await second()
    return writeRecords(body)
  })
}

const quote = (text: string) => ({ text, book: '', author: '', ts: '', bookId: '7' })

async function write({ records }: App, word: string) {
  await records.saveBookRecord('notes', '7', `Початок\n${word}`, 'Початок')
  await records.saveBookRecord('tags', '7', ['дорога', word], ['дорога'])
  await records.editQuote((await records.getQuotes()).find((q) => q.text === 'Рядок')!, `Рядок\n${word}`)
  const col = (await records.getCollections())[0]!
  await records.editCollection(col, { books: [...col.books, word === 'телефон' ? '2' : '3'] })
  const { useLocalData } = await import('./useLocalData')
  const mark = (await useLocalData().getBookmarks('7'))[0]!
  await records.editBookmark({ ...mark, bookId: '7' }, `тут\n${word}`)
  await records.saveBookRecord('notes', word === 'телефон' ? '8' : '9', word)
  await records.addQuote(quote(word))
}

it('both changes stay, in every kind of record', async () => {
  await phone.records.saveBookRecord('notes', '7', 'Початок')
  await phone.records.saveBookRecord('tags', '7', ['дорога'])
  await phone.records.addQuote(quote('Рядок'))
  await phone.records.addCollection('Полиця', ['1'])
  await phone.records.addBookmark({ bookId: '7', track: 0, time: 5, note: 'тут', ts: '' })
  await phone.sync()
  await other.use(tablet.sync)

  online.value = false
  await write(phone, 'телефон')
  await other.use(() => write(tablet, 'планшет'))
  online.value = true
  meetHalfway(() => other.use(tablet.sync))
  await phone.sync()
  await other.use(tablet.sync)

  const texts = (rows: { text: string }[]) => rows.map(({ text }) => text).sort()
  const words = (text: string | undefined) => text?.split('\n').sort()
  const { notes, tags, quotes, collections, bookmarks } = server.data
  expect(words(notes['7'])).toEqual(['Початок', 'планшет', 'телефон'])
  expect(notes).toMatchObject({ '8': 'телефон', '9': 'планшет' })
  expect(tags['7']!.sort()).toEqual(['дорога', 'планшет', 'телефон'])
  expect(texts(quotes)).toEqual(['Рядок\nпланшет\nтелефон', 'планшет', 'телефон'])
  expect(collections[0]!.books.sort()).toEqual([1, 2, 3])
  expect(words(bookmarks[0]!.note)).toEqual(['планшет', 'телефон', 'тут'])
  for (const see of [async () => phone.records, () => other.use(async () => tablet.records)]) {
    const records = await see()
    const read = async () => [await records.getBookRecords('notes'), texts(await records.getQuotes())]
    expect(records === phone.records ? await read() : await other.use(read)).toEqual([notes, texts(quotes)])
  }
})

it('one deletes, the other one writes on: what is written stays', async () => {
  await phone.records.saveBookRecord('notes', '7', 'Початок')
  await phone.sync()
  await other.use(tablet.sync)
  online.value = false
  await phone.records.saveBookRecord('notes', '7', '')
  await other.use(() => tablet.records.saveBookRecord('notes', '7', 'Початок і далі'))
  online.value = true
  meetHalfway(() => other.use(tablet.sync))
  await phone.sync()
  expect(server.data.notes).toEqual({ '7': 'Початок і далі' })
  expect(await phone.records.getBookRecord('notes', '7')).toBe('Початок і далі')
})

/** Any order of changes, breaks on the way there and back, and the other device right before a write */
it('no text is lost, whoever is first', { timeout: 60_000 }, async () => {
  let seed = 7
  const roll = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n)
  let breaks: string | undefined
  let meeting = false
  let now = phone
  const as = (app: App, work: () => Promise<unknown>) => {
    const before = now
    now = app
    return (app === before ? work() : other.use(work)).finally(() => (now = before))
  }
  server.api.writeRecords.mockImplementation(async (body) => {
    if (!meeting && roll(2)) {
      meeting = true
      const app = now === phone ? tablet : phone
      await as(app, app.sync)
      meeting = false
    }
    const answer = breaks !== 'there' && (await writeRecords(body))
    if (breaks || !answer) throw new TypeError('Failed to fetch')
    return answer
  })
  const rounds = Number(import.meta.env.VITE_ROUNDS ?? 60)
  for (let round = 0; round < rounds; round++) {
    clearAll()
    other = anotherDevice()
    server.reset()
    const written: string[] = []
    for (let step = 0; step < 14; step++) {
      const app = roll(2) ? phone : tablet
      await as(app, async () => {
        const { records } = app
        online.value = roll(3) > 0
        breaks = [undefined, undefined, 'there', 'back'][roll(4)]
        const text = `w${step};`
        const [some] = await records.getQuotes()
        if (roll(2)) {
          const note = (await records.getBookRecord('notes', '7')) ?? ''
          await records.saveBookRecord(
            'notes',
            '7',
            roll(2) ? `${note} ${text}`.trim() : `${text}\n${note}`.trim(),
            note,
          )
        } else if (some && roll(3)) await records.editQuote(some, `${some.text} ${text}`)
        else await records.addQuote(quote(text))
        written.push(text)
        await app.sync()
        online.value = true
        breaks = undefined
      })
    }
    for (let i = 0; i < 2; i++) for (const app of [phone, tablet]) await as(app, app.sync)
    const texts = async ({ records }: App) => [
      (await records.getBookRecord('notes', '7')) ?? '',
      ...(await records.getQuotes()).map((q) => q.text).sort(),
    ]
    await phone.sync()
    const here = await texts(phone)
    expect(await other.use(() => texts(tablet))).toEqual(here)
    expect([server.data.notes['7'] ?? '', ...server.data.quotes.map((q) => q.text).sort()]).toEqual(here)
    for (const text of written) {
      expect(here.join('|').split(text).length - 1, `${text} in round ${round}: ${here.join('|')}`).toBe(1)
    }
  }
})

it('two windows of one device: nothing is doubled, neither what an earlier version left nor what the server has', async () => {
  shareLocks()
  const { useLocalData } = await import('./useLocalData')
  await useLocalData().addQuote({ ...quote('Рядок'), bookId: undefined })
  await useLocalData().saveCollection({ id: 1766000000000, name: 'Полиця', description: '', books: ['1'], created: '' })
  await Promise.all([phone.sync(), tablet.sync()])
  await phone.sync()
  expect(server.data.quotes).toHaveLength(1)
  expect(server.data.collections).toHaveLength(1)

  server.keep('quotes', 'u1', { ...quote('Здалеку'), book_id: null })
  server.keep('collections', 'u2', { name: 'Здалеку', books: [7], description: '', ts: '' })
  await Promise.all([phone.sync(), tablet.sync()])
  expect((await phone.records.getQuotes()).map(({ text }) => text).sort()).toEqual(['Здалеку', 'Рядок'])
  expect((await phone.records.getCollections()).map(({ name }) => name).sort()).toEqual(['Здалеку', 'Полиця'])
})
