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

const mockLocal = {
  getAllProgress: vi.fn().mockResolvedValue({}),
  importProgress: vi.fn().mockResolvedValue(undefined),
  setSettings: vi.fn().mockResolvedValue(undefined),
  getAllBookmarks: vi.fn().mockResolvedValue({}),
  mergeBookmarks: vi.fn().mockResolvedValue(undefined),
}

vi.mock('./useLocalData', () => ({
  useLocalData: vi.fn(() => mockLocal),
}))

const mockOnReconnectPermanent = vi.fn()
vi.mock('./useNetwork', () => ({
  onReconnectPermanent: (...args: unknown[]) => mockOnReconnectPermanent(...args),
}))

const mockQueue = { replay: vi.fn().mockResolvedValue(undefined), waiting: vi.fn().mockReturnValue(false) }
vi.mock('./useOfflineQueue', () => ({ useOfflineQueue: () => mockQueue }))

const mockSyncRecords = vi.fn().mockResolvedValue(undefined)
vi.mock('./useRecords', () => ({ syncRecords: () => mockSyncRecords() }))

const mockApi = {
  getAllProgress: vi.fn().mockResolvedValue({}),
  setProgress: vi.fn().mockResolvedValue({ ok: true }),
  getUserSettings: vi.fn().mockResolvedValue({ yearly_goal: 24, playback_speed: 1 }),
  getAllBookmarksMap: vi.fn().mockResolvedValue({}),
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

  mockApi.getAllProgress.mockClear().mockResolvedValue({})
  mockApi.setProgress.mockClear().mockResolvedValue({ ok: true })
  mockApi.getUserSettings.mockClear().mockResolvedValue({ yearly_goal: 24, playback_speed: 1 })
  mockApi.getAllBookmarksMap.mockClear().mockResolvedValue({})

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

    expect(mockApi.getAllProgress).not.toHaveBeenCalled()
    expect(mockLocal.importProgress).not.toHaveBeenCalled()
  })

  it('syncs all data types when logged in', async () => {
    mockUser.value = null
    await callUseSync()

    // Log in
    mockUser.value = { id: '1' }
    await nextTick()
    await flushPromises()

    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(1)
    expect(mockApi.getUserSettings).toHaveBeenCalledTimes(1)
    expect(mockSyncRecords).toHaveBeenCalledTimes(1)
    expect(mockApi.getAllBookmarksMap).toHaveBeenCalledTimes(1)

    expect(mockLocal.importProgress).toHaveBeenCalledTimes(1)
    expect(mockLocal.setSettings).toHaveBeenCalledWith({ yearly_goal: 24, playback_speed: 1 })
  })

  it('does not re-sync if already synced', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    // First sync fires immediately via { immediate: true }
    await nextTick()
    await flushPromises()
    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(1)

    // Calling useSync again — the synced flag is still true, so the second
    // watch fires with immediate:true but hits the `if (synced) return` guard
    await callUseSync()
    await nextTick()
    await flushPromises()
    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(1)
  })

  it('resets synced flag on logout and re-syncs on next login', async () => {
    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()
    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(1)

    // Logout
    mockUser.value = null
    await nextTick()
    await flushPromises()

    // Login again — should re-sync because synced was reset to false
    mockUser.value = { id: '2' }
    await nextTick()
    await flushPromises()
    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(2)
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
    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(1)

    // Simulate reconnect — call the registered callback
    const reconnectCb = mockOnReconnectPermanent.mock.calls[0]![0]
    await reconnectCb()
    await flushPromises()

    expect(mockApi.getAllProgress).toHaveBeenCalledTimes(2)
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

    expect(mockApi.getAllProgress).not.toHaveBeenCalled()
  })

  it('handles individual sync failures gracefully (Promise.allSettled)', async () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    mockApi.getAllProgress.mockRejectedValue(new Error('timeout'))

    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()

    // syncAll should not throw — Promise.allSettled handles partial failures
    // The remaining sync tasks should still complete
    expect(mockSyncRecords).toHaveBeenCalledTimes(1)
    expect(mockLocal.setSettings).toHaveBeenCalledTimes(1)
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('1/4'))

    consoleSpy.mockRestore()
  })

  it('maps server progress into importProgress', async () => {
    mockApi.getAllProgress.mockResolvedValue({
      'book-1': { pct: 50 },
      'book-2': { pct: 100 },
    })

    mockUser.value = { id: '1' }
    await callUseSync()

    await nextTick()
    await flushPromises()

    expect(mockLocal.importProgress).toHaveBeenCalledWith({ 'book-1': 50, 'book-2': 100 })
  })

  it('the further progress counts, whichever side has it', async () => {
    mockLocal.getAllProgress.mockResolvedValueOnce({ '7': 90, '8': 10, '9': 50, 'lb:1': 60 })
    mockApi.getAllProgress.mockResolvedValue({ '7': { pct: 40 }, '8': { pct: 70 }, '9': { pct: 50 } })
    mockUser.value = { id: '1' }
    await callUseSync()
    await flushPromises()
    expect(mockLocal.importProgress).toHaveBeenCalledWith({ '8': 70 })
    expect(mockApi.setProgress.mock.calls).toEqual([['7', 90]])
  })
})
