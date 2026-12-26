import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const loggedIn = ref(false)
const online = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }) }))
const server = await vi.hoisted(async () => (await import('../test/server')).fakeServer())
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api: server.api }))

const { useBookStatus } = await import('./useBookStatus')
const { syncRecords } = await import('./useRecords')
const { saveStatus, withStatus } = useBookStatus()
const statusOf = async (id: string, book_status?: Book['book_status']) =>
  (await withStatus([{ id, book_status } as Book]))[0]!.book_status

beforeEach(() => {
  clearAll()
  server.reset()
  vi.clearAllMocks()
  loggedIn.value = false
  online.value = true
})

describe('useBookStatus', () => {
  it.each([
    ['fs:Books/Kobzar', false],
    ['lb:uuid', false],
    ['7', false],
    ['lb:uuid', true],
    ['ub:u1:slug', true],
  ])('%s, signed in: %s: kept on the device, the server is not asked', async (id, signedIn) => {
    loggedIn.value = signedIn
    await saveStatus(id, 'paused')
    expect(await statusOf(id)).toBe('paused')
    await saveStatus(id, undefined)
    expect(await statusOf(id)).toBeUndefined()
    expect(server.api.writeRecords).not.toHaveBeenCalled()
  })

  it('a book in a folder of the device: the device answers, and the account keeps it', async () => {
    loggedIn.value = true
    await saveStatus('fs:Kobzar', 'reading')
    await syncRecords(['statuses'])
    expect(server.data.statuses).toEqual({ 'fs:Kobzar': 'reading' })
    expect(await statusOf('fs:Kobzar')).toBe('reading')
  })

  it('a catalog book of a signed-in listener follows the server', async () => {
    loggedIn.value = true
    await saveStatus('7', 'reading')
    await syncRecords(['statuses'])
    expect(server.data.statuses).toEqual({ '7': 'reading' })
    expect(await statusOf('7', 'done')).toBe('done')
  })

  it('offline the device answers', async () => {
    loggedIn.value = true
    online.value = false
    await saveStatus('7', 'reading')
    expect(await statusOf('7', 'done')).toBe('reading')
  })

  it('what the server did not take is seen here and goes with the next sync', async () => {
    loggedIn.value = true
    server.api.writeRecords.mockRejectedValueOnce(new Error('500'))
    await saveStatus('7', 'reading')
    await syncRecords([])
    expect(await statusOf('7')).toBe('reading')
    await syncRecords(['statuses'])
    expect(server.data.statuses).toEqual({ '7': 'reading' })
    expect(await statusOf('7')).toBeUndefined() // the lists have it from the server by now
  })
})
