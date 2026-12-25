import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { clearAll } from '../test/idbMemory'
import type { Book } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const loggedIn = ref(false)
const online = ref(true)
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: loggedIn }) }))
vi.mock('./useNetwork', () => ({ useNetwork: () => ({ isOnline: online }) }))
const api = vi.hoisted(() => ({ setBookStatus: vi.fn(async () => ({})), removeBookStatus: vi.fn(async () => ({})) }))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api }))

const { useBookStatus } = await import('./useBookStatus')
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
    expect(api.setBookStatus).toHaveBeenCalledWith('7', 'reading')
    expect(await statusOf('7', 'done')).toBe('done')
  })

  it('offline the device answers', async () => {
    loggedIn.value = true
    online.value = false
    await saveStatus('7', 'reading')
    expect(await statusOf('7', 'done')).toBe('reading')
  })

  it('nothing changes here when the server refuses', async () => {
    loggedIn.value = true
    await saveStatus('7', 'reading')
    api.removeBookStatus.mockRejectedValueOnce(new Error('500'))
    await expect(saveStatus('7', undefined)).rejects.toThrow()
    online.value = false
    expect(await statusOf('7')).toBe('reading')
  })
})
