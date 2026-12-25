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
}

vi.mock('./useLocalData', async (original) => ({
  isServerBook: (await original<typeof import('./useLocalData')>()).isServerBook,
  useLocalData: vi.fn(() => mockLocal),
}))

const mockOnReconnectPermanent = vi.fn()
vi.mock('./useNetwork', () => ({
  onReconnectPermanent: (...args: unknown[]) => mockOnReconnectPermanent(...args),
}))

const mockQueue = { replay: vi.fn().mockResolvedValue(undefined), waiting: vi.fn().mockReturnValue(false) }
vi.mock('./useOfflineQueue', () => ({ useOfflineQueue: () => mockQueue }))

const mockSyncRecords = vi.fn().mockResolvedValue(undefined)
vi.mock('./useRecords', async (original) => ({
  ...(await original<typeof import('./useRecords')>()),
  syncRecords: () => mockSyncRecords(),
}))

let changes: Record<string, Record<string, { updated: string; deleted: boolean }>> = {}
const usual = { yearly_goal: 24, playback_speed: 1 }
const mockApi = {
  getUserSettings: vi.fn(async () => usual),
  updateUserSettings: vi.fn(async () => usual),
  setPlaybackPosition: vi.fn(async () => ({ ok: true })),
  getChanges: vi.fn(async () => ({ now: new Date().toISOString(), changes })),
}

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

  Object.values(mockApi).forEach((fn) => fn.mockClear())
  mockApi.getUserSettings.mockResolvedValue(usual)
  settings = settingsRow = undefined
  positions = {}
  changes = {}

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

    expect(mockApi.getUserSettings).not.toHaveBeenCalled()
    expect(mockSyncRecords).not.toHaveBeenCalled()
  })

  it('syncs all data types when logged in', async () => {
    mockUser.value = null
    await callUseSync()

    // Log in
    mockUser.value = { id: '1' }
    await nextTick()
    await flushPromises()

    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)
    expect(mockSyncRecords).toHaveBeenCalledTimes(1)
    expect(mockLocal.setSettings).toHaveBeenCalledWith({ yearly_goal: 24, playback_speed: 1 })
  })

  it('does not re-sync if already synced', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    // First sync fires immediately via { immediate: true }
    await nextTick()
    await flushPromises()
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)

    // Calling useSync again — the synced flag is still true, so the second
    // watch fires with immediate:true but hits the `if (synced) return` guard
    await callUseSync()
    await nextTick()
    await flushPromises()
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)
  })

  it('resets synced flag on logout and re-syncs on next login', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)

    // Logout
    mockUser.value = null
    await nextTick()
    await flushPromises()

    // Login again — should re-sync because synced was reset to false
    mockUser.value = { id: '2' }
    await nextTick()
    await flushPromises()
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(2)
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
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)

    // Simulate reconnect — call the registered callback
    const reconnectCb = mockOnReconnectPermanent.mock.calls[0]![0]
    await reconnectCb()
    await flushPromises()

    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(2)
  })

  it("what was changed offline goes first; while the settings wait, the server's are not taken", async () => {
    mockQueue.waiting.mockReturnValueOnce(true)
    mockUser.value = { id: '1' }
    await callUseSync()
    await flushPromises()
    expect(mockQueue.replay).toHaveBeenCalled()
    expect(mockApi.getUserSettings).not.toHaveBeenCalled()
  })

  it('reconnect callback does not sync when logged out', async () => {
    mockUser.value = null
    await callUseSync()

    await nextTick()
    await flushPromises()

    const reconnectCb = mockOnReconnectPermanent.mock.calls[0]![0]
    await reconnectCb()
    await flushPromises()

    expect(mockApi.getUserSettings).not.toHaveBeenCalled()
  })

  it('handles individual sync failures gracefully (Promise.allSettled)', async () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    mockApi.getUserSettings.mockRejectedValue(new Error('timeout'))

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
  const at = (time: string) => ({ updated: `2026-12-24 ${time}`, deleted: false })

  it('settings: what was chosen on another device is taken, once this one has nothing newer', async () => {
    settings = usual
    settingsRow = { base: usual, seen: Date.parse('2026-12-24T10:00:00Z') }
    changes = { settings: { '': at('11:00:00.000') } }
    mockApi.getUserSettings.mockResolvedValue(chosen)
    await syncOnce()
    expect(settings).toEqual(chosen)
    expect(mockApi.updateUserSettings).not.toHaveBeenCalled()
  })

  it.each([
    ['a new server, where no one has chosen anything', {}],
    ['a server brought back from an old copy', { settings: { '': at('09:00:00.000') } }],
  ])('settings: %s gets those of this device', async (_name, there) => {
    settings = chosen
    settingsRow = { base: chosen, seen: Date.parse('2026-12-24T10:00:00Z') }
    changes = there
    await syncOnce()
    expect(settings).toEqual(chosen)
    expect(mockApi.updateUserSettings).toHaveBeenCalledWith(chosen)
  })

  it('places: a server that lacks them or has older ones gets those of this device', async () => {
    const place = (time: string) => ({ track_index: 1, position: 5, filename: '', updated: `2026-12-24T${time}Z` })
    positions = { '7': place('10:00:00'), '8': place('10:00:00'), '9': place('10:00:00'), 'lb:1': place('10:00:00') }
    changes = { places: { '7': at('10:00:00'), '8': at('09:00:00') } }
    await syncOnce()
    expect(mockApi.setPlaybackPosition.mock.calls.map(([id]: unknown[]) => id)).toEqual(['8', '9'])
  })
})
