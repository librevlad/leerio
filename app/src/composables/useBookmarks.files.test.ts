/** A bookmark in a folder that holds other files on each of the devices */
import { beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { anotherDevice, clearAll } from '../test/idbMemory'
import type { FsBookMeta } from '../types'
import { marksIn } from '../utils/places'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(true) }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: ref(true) }), onReconnectPermanent: vi.fn() }))
const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
const { api } = server
vi.mock('../api', () => ({ api: server.api }))

const { exportLocalData, importLocalData, readMemoryData, useLocalData } = await import('./useLocalData')
const { syncRecords, useRecords } = await import('./useRecords')
const { useFileScanner } = await import('./useFileScanner')
const local = useLocalData()
const records = useRecords()
const { fsBooks } = useFileScanner()

const ID = 'fs:Кобзар'
const FULL = ['00 Вступ.mp3', '01 Дорога.mp3', '02 Річка.mp3', '03 Дім.mp3']
const PART = FULL.slice(1)
const SPOT = { bookId: ID, time: 40, note: '' }

function folder(names: string[]) {
  const tracks = names.map((filename, index) => ({ index, filename, path: `Audiobooks/Кобзар/${filename}` }))
  fsBooks.value = { [ID]: { id: ID, title: 'Кобзар', author: '', tracks } as unknown as FsBookMeta }
}
let storages: Record<string, ReturnType<typeof anotherDevice>>
/** `files` of the book on that device */
function on<T>(name: 'phone' | 'tablet', files: string[], work: () => Promise<T>) {
  folder(files)
  return storages[name]!.use(work)
}

const marks = () => local.getBookmarks(ID)
const opened = async () => {
  const { tracks } = fsBooks.value[ID]!
  return (await marks()).map((mark) => tracks[marksIn(tracks)(mark) ?? -1]?.filename)
}
const kept = () => server.data.bookmarks.map(({ track, filename, note }) => [track, filename, note])
/** Writes since the last call */
function writes() {
  const count = api.writeRecords.mock.calls.length
  api.writeRecords.mockClear()
  return count
}
const now = () => new Date().toISOString()
/** In a version that did not write the names down */
const markEarlier = (track: number) => records.addBookmark({ ...SPOT, track, ts: now() })

beforeEach(async () => {
  await syncRecords()
  clearAll()
  server.reset()
  server.settings.names = true
  storages = { phone: anotherDevice(), tablet: anotherDevice() }
  writes()
})

it('opens its own chapter on each of them, and none writes its own number over the other', async () => {
  await on('phone', FULL, async () => {
    await records.addBookmark({ ...SPOT, track: 2, filename: FULL[2], ts: now() })
    await syncRecords()
  })
  expect(writes()).toBe(1)
  await on('tablet', PART, async () => {
    await syncRecords()
    expect(await opened()).toEqual(['02 Річка.mp3'])
    await syncRecords()
    expect(writes()).toBe(0)
    await records.editBookmark({ ...(await marks())[0]!, bookId: ID }, 'Думка')
    await syncRecords()
  })
  expect(kept()).toEqual([[2, '02 Річка.mp3', 'Думка']])
  await on('phone', FULL, async () => {
    await syncRecords()
    expect(await opened()).toEqual(['02 Річка.mp3'])
  })
})

it('files come to the folder of one of them: the bookmark is as it was for the other', async () => {
  await on('tablet', PART, async () => {
    await records.addBookmark({ ...SPOT, track: 1, filename: PART[1], ts: now() })
    await syncRecords()
    writes()
    await local.moveChapters(ID, [-1, 0, 1, 2], FULL, PART)
    folder(FULL)
    expect(await opened()).toEqual(['02 Річка.mp3'])
    await syncRecords()
  })
  expect(writes()).toBe(0)
  expect(kept()).toEqual([[1, '02 Річка.mp3', '']])
})

it('the file is not on the other one: the bookmark stays, and says of which file it is', async () => {
  await on('phone', FULL, async () => {
    await records.addBookmark({ ...SPOT, track: 0, filename: FULL[0], ts: now() })
    await syncRecords()
  })
  await on('tablet', PART, async () => {
    await syncRecords()
    await local.moveChapters(ID, [0, 1], PART.slice(0, 2), PART)
    folder(PART.slice(0, 2))
    await syncRecords()
    expect(await opened()).toEqual([undefined])
    expect(await marks()).toMatchObject([{ track: 0, filename: '00 Вступ.mp3' }])
  })
  expect(kept()).toEqual([[0, '00 Вступ.mp3', '']])
})

it('one of an earlier version gets its name from the device that made it, once', async () => {
  server.settings.names = false
  await on('phone', FULL, async () => {
    await markEarlier(2)
    await syncRecords()
  })
  server.settings.names = true
  await on('tablet', PART, async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    await syncRecords()
    clock.mockRestore()
    // By its number, as before: whose number it is nobody knows here
    expect(await opened()).toEqual(['03 Дім.mp3'])
    await syncRecords()
  })
  expect([writes(), kept()]).toEqual([1, [[2, null, '']]])
  await on('phone', FULL, async () => {
    await syncRecords()
    expect([writes(), kept()]).toEqual([1, [[2, '02 Річка.mp3', '']]])
    await syncRecords()
    await syncRecords()
  })
  await on('tablet', PART, async () => {
    await syncRecords()
    await syncRecords()
    expect(await opened()).toEqual(['02 Річка.mp3'])
  })
  expect(writes()).toBe(0)
})

it('a server that does not know the names is not told of them again and again', async () => {
  server.settings.names = false
  await on('phone', FULL, async () => {
    await records.addBookmark({ ...SPOT, track: 2, filename: FULL[2], ts: now() })
    await syncRecords()
    writes()
    await syncRecords()
    expect(writes()).toBe(0)
    expect(await marks()).toMatchObject([{ filename: '02 Річка.mp3' }])
    // It does now, and has nothing but the number
    server.settings.names = true
    await syncRecords()
  })
  expect(kept()).toEqual([[2, '02 Річка.mp3', '']])
})

it('an earlier app on one of them changes the note: the name stays', async () => {
  await on('phone', FULL, async () => {
    await records.addBookmark({ ...SPOT, track: 2, filename: FULL[2], ts: now() })
    await syncRecords()
  })
  const { records: rows, server: name } = await api.getRecords(['bookmarks'])
  const [[key, { rev }]] = Object.entries(rows.bookmarks!) as [[string, { rev?: string }]]
  const value = { book_id: ID, track: 2, time: 40, note: 'Думка', ts: '' }
  await api.writeRecords({ server: name, writes: [{ kind: 'bookmarks', key, expected: rev!, mark: 'a1', value }] })
  await on('phone', FULL, syncRecords)
  expect(kept()).toEqual([[2, '02 Річка.mp3', 'Думка']])
})

it('a copy of this device is restored on one with other files: the chapter is known by its name', async () => {
  const copy = await on('phone', FULL, async () => {
    await markEarlier(2)
    return exportLocalData()
  })
  await on('tablet', PART, async () => {
    await importLocalData(copy)
    await importLocalData(copy)
    expect(await opened()).toEqual(['02 Річка.mp3'])
  })
})

it('a copy of an earlier version has only numbers: they are not taken for those of here', async () => {
  const mark = { id: Date.now(), track: 2, time: 40, note: '', ts: now() }
  await on('tablet', PART, async () => {
    await importLocalData({ bookmarks: [[ID, [mark]]] })
    expect((await marks()).map(({ track, filename }) => [track, filename])).toEqual([[2, null]])
    // Deleted here and brought back, it is still known by its number only
    await records.addBookmark({ ...SPOT, track: 1, filename: null, ts: now() })
    expect((await marks()).map(({ filename }) => filename)).toEqual([null, null])
  })
})

/** Files come to the folder of the tablet, which knows of the bookmark nothing but its number */
async function guessOnTablet() {
  await on('tablet', PART, async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    await syncRecords()
    clock.mockRestore()
  })
  server.settings.names = true
  await on('tablet', PART, async () => {
    await local.moveChapters(ID, [-1, 0, 1, 2], FULL, PART)
    folder(FULL)
    await syncRecords()
  })
  expect(kept()).toEqual([[2, '03 Дім.mp3', '']])
}

it.each(['an earlier version', 'this version, while the server did not keep names'])(
  'made in %s: the device that made it knows its chapter better than the one that took it by its number',
  async (made) => {
    server.settings.names = false
    await on('phone', FULL, async () => {
      if (made === 'an earlier version') await markEarlier(2)
      else await records.addBookmark({ ...SPOT, track: 2, filename: FULL[2], ts: now() })
      await syncRecords()
    })
    await guessOnTablet()
    writes()
    await on('phone', FULL, async () => {
      await syncRecords()
      expect(await opened()).toEqual(['02 Річка.mp3'])
      await syncRecords()
    })
    await on('tablet', FULL, async () => {
      await syncRecords()
      expect(await opened()).toEqual(['02 Річка.mp3'])
      await syncRecords()
    })
    expect([writes(), kept()]).toEqual([1, [[2, '02 Річка.mp3', '']]])
  },
)

it('two devices take it for their own, as after a copy restored in an earlier version: they do not go on for ever', async () => {
  await on('phone', FULL, async () => {
    await markEarlier(2)
    await syncRecords()
  })
  const copy = await storages.phone!.use(async () => structuredClone(await local.storedMarks()))
  await on('tablet', PART, () => local.saveMark({ ...copy[0]!, filename: undefined }))
  for (let i = 0; i < 3; i++) {
    writes()
    await on('phone', FULL, syncRecords)
    await on('tablet', PART, syncRecords)
  }
  expect([writes(), kept().length]).toEqual([0, 1])
})

it('the memory of books knows the chapter of a bookmark of an earlier version: brought back, it is the same one', async () => {
  await on('phone', FULL, async () => {
    await markEarlier(2)
    const { bookmarks } = await readMemoryData()
    expect(bookmarks).toMatchObject([[ID, [{ track: 2, filename: '02 Річка.mp3' }]]])
  })
})

it('it comes to another device the moment it is made: that one does not take it for its own', async () => {
  server.settings.names = false
  await on('phone', FULL, async () => {
    await markEarlier(2)
    await syncRecords()
  })
  await on('tablet', PART, syncRecords)
  server.settings.names = true
  await on('tablet', PART, syncRecords)
  expect(kept()).toEqual([[2, null, '']])
  await on('phone', FULL, syncRecords)
  expect(kept()).toEqual([[2, '02 Річка.mp3', '']])
})

it('a device without the file, where the order alone points at another one, writes nothing over it', async () => {
  const numbered = ['01.mp3', '02.mp3', '03.mp3']
  await on('phone', FULL, async () => {
    await records.addBookmark({ ...SPOT, track: 2, filename: '07 Гора.mp3', ts: now() })
    await syncRecords()
  })
  writes()
  await on('tablet', numbered, async () => {
    await syncRecords()
    await local.moveChapters(ID, [0, 2], ['01.mp3', '03.mp3'], numbered)
    folder(['01.mp3', '03.mp3'])
    await syncRecords()
  })
  expect([writes(), kept()]).toEqual([0, [[2, '07 Гора.mp3', '']]])
})

it('the files are given other names twice, and only their order tells which is which: the bookmark follows', async () => {
  const names = [PART, ['101.mp3', '102.mp3', '103.mp3'], ['Дорога.mp3', 'Річка.mp3', 'Дім.mp3']]
  await on('phone', PART, async () => {
    await records.addBookmark({ ...SPOT, track: 1, filename: PART[1], ts: now() })
    await syncRecords()
    for (const [i, next] of names.slice(1).entries()) {
      await local.moveChapters(ID, [0, 1, 2], next, names[i])
      folder(next)
      await syncRecords()
      expect(await opened()).toEqual([next[1]])
    }
  })
})
