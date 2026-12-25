import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const loggedIn = ref(false)
const online = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }) }))
const api = vi.hoisted(() => ({
  getChanges: vi.fn(async () => ({})),
  getAllBookStatuses: vi.fn(async () => ({})),
  setBookStatus: vi.fn(async () => ({})),
  removeBookStatus: vi.fn(async () => ({})),
}))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))

const { useBookStatus } = await import('./useBookStatus')
const { syncRecords } = await import('./useRecords')
const { saveStatus, withStatus } = useBookStatus()
const statusOf = async (id: string, book_status?: Book['book_status']) =>
  (await withStatus([{ id, book_status } as Book]))[0]!.book_status

beforeEach(() => {
  clearAll()
  vi.clearAllMocks()
  loggedIn.value = false
  online.value = true
})

describe('useBookStatus', () => {
  it.each([
    ['fs:Books/Kobzar', false],
    ['lb:uuid', false],
    ['7', false],
    ['fs:Books/Kobzar', true],
    ['lb:uuid', true],
    ['ub:u1:slug', true],
  ])('%s, signed in: %s: kept on the device, the server is not asked', async (id, signedIn) => {
    loggedIn.value = signedIn
    await saveStatus(id, 'paused')
    expect(await statusOf(id)).toBe('paused')
    await saveStatus(id, undefined)
    expect(await statusOf(id)).toBeUndefined()
    expect(api.setBookStatus).not.toHaveBeenCalled()
    expect(api.removeBookStatus).not.toHaveBeenCalled()
  })

  it('a catalog book of a signed-in listener follows the server', async () => {
    loggedIn.value = true
    await saveStatus('7', 'reading')
    await syncRecords(['statuses'])
    expect(api.setBookStatus).toHaveBeenCalledWith('7', 'reading')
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
    api.setBookStatus.mockRejectedValueOnce(new Error('500'))
    await saveStatus('7', 'reading')
    await syncRecords([])
    expect(await statusOf('7')).toBe('reading')
    await syncRecords(['statuses'])
    expect(api.setBookStatus).toHaveBeenCalledTimes(2)
    expect(await statusOf('7')).toBeUndefined() // the lists have it from the server by now
  })
})
