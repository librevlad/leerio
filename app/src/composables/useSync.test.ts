import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, computed, nextTick, effectScope, type EffectScope } from 'vue'

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

function flushPromises() {
  return new Promise<void>((r) => setTimeout(r, 0))
}

/* ------------------------------------------------------------------ */
/*  Mocks                                                             */
/* ------------------------------------------------------------------ */

// Auth — real Vue reactivity so watch() inside useSync fires properly
const mockUser = ref<{ id: string } | null>(null)
const mockIsLoggedIn = computed(() => !!mockUser.value)

vi.mock('./useAuth', () => ({
  useAuth: vi.fn(() => ({ isLoggedIn: mockIsLoggedIn })),
}))

let settings: { yearly_goal: number; playback_speed: number } | undefined
let settingsRow: Record<string, unknown> | undefined
let positions: Record<string, object> = {}
const mockLocal = {
  getSettings: vi.fn(async () => settings),
  setSettings: vi.fn(async (next: typeof settings) => void (settings = next)),
  getSyncRow: vi.fn(async () => settingsRow),
  setSyncRow: vi.fn(async (_kind: string, _key: string, row: typeof settingsRow) => void (settingsRow = row)),
  getPositions: vi.fn(async () => positions),
  hasAbsentBooks: vi.fn(async () => false),
}

vi.mock('./useLocalData', async (original) => ({
  ...(await original<typeof import('./useLocalData')>()),
  useLocalData: vi.fn(() => mockLocal),
}))

const mockOnReconnectPermanent = vi.fn()
vi.mock('./useNetwork', () => ({
  onReconnectPermanent: (...args: unknown[]) => mockOnReconnectPermanent(...args),
}))

const mockQueue = {
  replay: vi.fn().mockResolvedValue(undefined),
  waiting: vi.fn().mockReturnValue(false),
  find: vi.fn().mockReturnValue([]),
  drop: vi.fn(),
}
vi.mock('./useOfflineQueue', () => ({ useOfflineQueue: () => mockQueue }))

const met = vi.hoisted(() => vi.fn(async (_id: string, _options: { again?: boolean }) => {}))
vi.mock('./usePlayer', () => ({ takeNativePlaces: async () => {}, meetPlace: met }))

const mockSyncRecords = vi.fn().mockResolvedValue(undefined)
vi.mock('./useRecords', async (original) => ({
  ...(await original<typeof import('./useRecords')>()),
  syncRecords: () => mockSyncRecords(),
}))

type There = { value?: object; rev?: string; updated?: string; deleted?: boolean; history?: string[] }
let records: Record<string, Record<string, There>> = {}
let places: Record<string, string> = {}
let gone: string[] = []
const usual = { yearly_goal: 24, playback_speed: 1 }
const mockApi = {
  updateUserSettings: vi.fn(async () => usual),
  getRecords: vi.fn(async (_kinds: string[]) => ({
    server: 's1',
    now: new Date().toISOString(),
    records,
    places,
    gone,
  })),
}
/** How many times the settings of the server were read */
const settingsRead = () => mockApi.getRecords.mock.calls.filter(([kinds]) => kinds.includes('settings')).length

vi.mock('../api', () => ({
  apiUrl: (path: string) => path,
  api: mockApi,
}))

/* ------------------------------------------------------------------ */
/*  Reset between tests                                               */
/* ------------------------------------------------------------------ */

let scope: EffectScope

beforeEach(() => {
  vi.resetModules()

  // Reset reactive user state
  mockUser.value = null

  // Reset all mock call counts
  Object.values(mockLocal).forEach((fn) => fn.mockClear())
  mockOnReconnectPermanent.mockClear()
  mockSyncRecords.mockClear()
  met.mockClear()

  Object.values(mockApi).forEach((fn) => fn.mockClear())
  settings = settingsRow = undefined
  positions = {}
  records = {}
  places = {}
  gone = []

  // Create a new effect scope so watchers from useSync are contained
  scope = effectScope()
})

afterEach(() => {
  // Stop all watchers created in this test so they don't leak into the next
  scope.stop()
})

/* ------------------------------------------------------------------ */
/*  Tests                                                             */
/* ------------------------------------------------------------------ */

describe('useSync', () => {
  async function callUseSync() {
    const mod = await import('./useSync')
    scope.run(() => mod.useSync())
  }

  it('does not sync when not logged in', async () => {
    mockUser.value = null
    await callUseSync()

    await nextTick()
    await flushPromises()

    expect(settingsRead()).toBe(0)
    expect(mockSyncRecords).not.toHaveBeenCalled()
  })

  it('syncs all data types when logged in', async () => {
    mockUser.value = null
    await callUseSync()

    // Log in
    mockUser.value = { id: '1' }
    await nextTick()
    await flushPromises()

    expect(settingsRead()).toBe(1)
    expect(mockSyncRecords).toHaveBeenCalledTimes(1)
    expect(mockLocal.setSettings).toHaveBeenCalledWith({ yearly_goal: 24, playback_speed: 1 })
  })

  it('does not re-sync if already synced', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    // First sync fires immediately via { immediate: true }
    await nextTick()
    await flushPromises()
    expect(settingsRead()).toBe(1)

    // Calling useSync again — the synced flag is still true, so the second
    // watch fires with immediate:true but hits the `if (synced) return` guard
    await callUseSync()
    await nextTick()
    await flushPromises()
    expect(settingsRead()).toBe(1)
  })

  it('resets synced flag on logout and re-syncs on next login', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()
    expect(settingsRead()).toBe(1)

    // Logout
    mockUser.value = null
    await nextTick()
    await flushPromises()

    // Login again — should re-sync because synced was reset to false
    mockUser.value = { id: '2' }
    await nextTick()
    await flushPromises()
    expect(settingsRead()).toBe(2)
  })

  it('registers reconnect callback', async () => {
    await callUseSync()

    expect(mockOnReconnectPermanent).toHaveBeenCalledTimes(1)
    expect(typeof mockOnReconnectPermanent.mock.calls[0]![0]).toBe('function')
  })

  it('registers reconnect callback only once', async () => {
    await callUseSync()
    await callUseSync()

    // reconnectRegistered flag prevents double registration
    expect(mockOnReconnectPermanent).toHaveBeenCalledTimes(1)
  })

  it('reconnect callback re-syncs when logged in', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()
    expect(settingsRead()).toBe(1)

    // Simulate reconnect — call the registered callback
    const reconnectCb = mockOnReconnectPermanent.mock.calls[0]![0]
    await reconnectCb()
    await flushPromises()

    expect(settingsRead()).toBe(2)
  })

  it("what was changed offline goes first; while the settings wait, the server's are not taken", async () => {
    mockQueue.waiting.mockReturnValueOnce(true)
    mockUser.value = { id: '1' }
    await callUseSync()
    await flushPromises()
    expect(mockQueue.replay).toHaveBeenCalled()
    expect(settingsRead()).toBe(0)
  })

  it('reconnect callback does not sync when logged out', async () => {
    mockUser.value = null
    await callUseSync()

    await nextTick()
    await flushPromises()

    const reconnectCb = mockOnReconnectPermanent.mock.calls[0]![0]
    await reconnectCb()
    await flushPromises()

    expect(settingsRead()).toBe(0)
  })

  it('handles individual sync failures gracefully (Promise.allSettled)', async () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    mockLocal.getSettings.mockRejectedValueOnce(new Error('storage'))

    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()

    // syncAll should not throw — Promise.allSettled handles partial failures
    // The remaining sync tasks should still complete
    expect(mockSyncRecords).toHaveBeenCalledTimes(1)
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('1/3'))

    consoleSpy.mockRestore()
  })

  async function syncOnce() {
    mockUser.value = { id: '1' }
    await callUseSync()
    await flushPromises()
    await flushPromises()
  }
  const chosen = { yearly_goal: 50, playback_speed: 1.5 }
  const at = (time: string, value: object): There => {
    const updated = `2026-12-24 ${time}.000`
    return { value, updated, rev: `${updated}~aa`, deleted: false }
  }
  const known = (value: object) => ({ base: value, seen: '2026-12-24 10:00:00.000~bb' })

  it('settings: what was chosen on another device is taken, once this one has nothing newer', async () => {
    settings = usual
    settingsRow = known(usual)
    records = { settings: { '': at('11:00:00', chosen) } }
    await syncOnce()
    expect(settings).toEqual(chosen)
    expect(mockApi.updateUserSettings).not.toHaveBeenCalled()
  })

  it.each([
    ['a new server, where no one has chosen anything', {}],
    ['a server brought back from an old copy', { settings: { '': at('09:00:00', usual) } }],
  ])('settings: %s gets those of this device', async (_name, there) => {
    settings = chosen
    settingsRow = known(chosen)
    records = there
    await syncOnce()
    expect(settings).toEqual(chosen)
    expect(mockApi.updateUserSettings).toHaveBeenCalledWith(chosen)
  })

  it('settings: only what was changed here is sent, another device may be changing the other one', async () => {
    settings = { ...usual, yearly_goal: 50 }
    settingsRow = known(usual)
    records = { settings: { '': { ...at('10:00:00', usual), rev: '2026-12-24 10:00:00.000~bb' } } }
    await syncOnce()
    expect(mockApi.updateUserSettings).toHaveBeenCalledWith({ yearly_goal: 50 })
  })

  const row = (value: object) => ({ settings: { '': { ...at('10:00:00', value), rev: '2026-12-24 10:00:00.000~bb' } } })

  it('settings: a goal switched off without a connection stays off, and goes off on the other device', async () => {
    const off = { ...usual, yearly_goal: 0 }
    settings = off
    settingsRow = known(chosen)
    records = row(chosen)
    await syncOnce()
    expect(mockApi.updateUserSettings).toHaveBeenCalledWith({ yearly_goal: 0, playback_speed: 1 })
    expect(settings).toEqual(off)

    mockUser.value = null
    await flushPromises()
    mockApi.updateUserSettings.mockClear()
    settings = chosen
    settingsRow = known(chosen)
    records = { settings: { '': at('11:00:00', off) } }
    await syncOnce()
    expect(settings).toEqual(off)
    expect(mockApi.updateUserSettings).not.toHaveBeenCalled()
  })

  const metWith = () => met.mock.calls.map(([id, { again }]) => (again ? `${id} again` : id)).sort()
  const time = '2026-12-24T10:00:00Z'
  const kept = { track_index: 1, position: 5, updated: time, sent: time, seen: time }

  it('places: what was not sent yet goes, and so does what the server has lost', async () => {
    const unsent = { ...kept, sent: undefined }
    positions = { '7': kept, '8': unsent, '9': kept, 'lb:1': unsent, 'fs:a': { track_index: 1, position: 5 } }
    places = { '7': time, '8': time, 'fs:a': time }
    await syncOnce()
    expect(metWith()).toEqual(['8', '9 again', 'fs:a'])
  })

  it('places of folders come at once, those of the catalog as a book is opened', async () => {
    positions = { '7': kept, 'fs:a': kept, 'fs:b': kept }
    places = { '7': '2026-12-25T10:00:00Z', 'fs:a': '2026-12-25T10:00:00Z', 'fs:b': time, 'fs:new': time }
    await syncOnce()
    expect(metWith()).toEqual(['fs:a', 'fs:new'])
  })

  it('the place of a book deleted on another device is not sent again', async () => {
    positions = { 'fs:a': kept }
    gone = ['fs:a']
    await syncOnce()
    expect(metWith()).toEqual([])
  })
})
