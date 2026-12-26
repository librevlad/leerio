import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/* ------------------------------------------------------------------ */
/*  Mocks                                                             */
/* ------------------------------------------------------------------ */

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
}))

const mockIsOnline = { value: true }

vi.mock('./composables/useNetwork', () => ({
  useNetwork: vi.fn(() => ({ isOnline: mockIsOnline })),
}))

const mockCache = {
  get: vi.fn().mockReturnValue(null),
  set: vi.fn(),
}

vi.mock('./composables/useOfflineCache', () => ({
  useOfflineCache: vi.fn(() => mockCache),
}))

const mockQueue = {
  forget: vi.fn(),
  enqueue: vi.fn(),
}

vi.mock('./composables/useOfflineQueue', () => ({
  useOfflineQueue: vi.fn(() => mockQueue),
}))

/* ------------------------------------------------------------------ */
/*  Imports (after mocks)                                             */
/* ------------------------------------------------------------------ */

import { audioUrl, coverUrl, userBookCoverUrl, apiUrl, api } from './api'

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

function mockFetchOk(data: unknown) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
  })
}

function mockFetch401() {
  return vi.fn().mockResolvedValue({
    ok: false,
    status: 401,
    statusText: 'Unauthorized',
    json: () => Promise.resolve({ detail: 'Not authenticated' }),
    text: () => Promise.resolve('Not authenticated'),
  })
}

function mockFetchError(status: number, body: string) {
  return vi.fn().mockResolvedValue({
    ok: false,
    status,
    statusText: 'Error',
    json: () => Promise.reject(new Error('not json')),
    text: () => Promise.resolve(body),
  })
}

/* ------------------------------------------------------------------ */
/*  Setup / teardown                                                  */
/* ------------------------------------------------------------------ */

const originalFetch = globalThis.fetch

beforeEach(() => {
  mockIsOnline.value = true
  mockCache.get.mockReset().mockReturnValue(null)
  mockCache.set.mockReset()
  mockQueue.enqueue.mockReset()
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

/* ------------------------------------------------------------------ */
/*  URL helpers                                                       */
/* ------------------------------------------------------------------ */

describe('audioUrl', () => {
  it('uses relative path', () => {
    expect(audioUrl('book-1', 2)).toBe('/api/audio/book-1/2?server=')
  })
})

describe('coverUrl', () => {
  it('uses relative path', () => {
    expect(coverUrl('book-1')).toBe('/api/books/book-1/cover?server=')
  })
})

describe('userBookCoverUrl', () => {
  it('uses relative path with slug', () => {
    expect(userBookCoverUrl('my-book')).toBe('/api/user/books/my-book/cover')
  })
})

describe('apiUrl', () => {
  it('prefixes path with /api', () => {
    expect(apiUrl('/books')).toBe('/api/books')
  })

  it('works with nested paths', () => {
    expect(apiUrl('/books/123/cover')).toBe('/api/books/123/cover')
  })
})

/* ------------------------------------------------------------------ */
/*  request() (tested via api methods)                                */
/* ------------------------------------------------------------------ */

describe('request (via api methods)', () => {
  it('returns parsed JSON on success', async () => {
    globalThis.fetch = mockFetchOk({ id: '1', title: 'Test Book' })

    const result = await api.getBook('1')
    expect(result).toEqual({ id: '1', title: 'Test Book' })
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/books/1',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', 'X-Leerio-App': '5', 'X-Leerio-Server': '' },
        credentials: 'include',
      }),
    )
  })

  it('throws "Not authenticated" on 401', async () => {
    globalThis.fetch = mockFetch401()

    await expect(api.getBook('1')).rejects.toThrow('Not authenticated')
  })

  it('throws with status and body text on other errors', async () => {
    globalThis.fetch = mockFetchError(500, 'Internal Server Error')

    await expect(api.getBook('1')).rejects.toThrow('500: Internal Server Error')
  })

  it('the caller can tell errors apart by status', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{"detail":"Book not found"}', { status: 404 }))
    await expect(api.getBook('1')).rejects.toMatchObject({ name: 'ApiError', status: 404 })
    await expect(api.cloudSyncBook(new FormData())).rejects.toMatchObject({ name: 'ApiError', status: 404 })
  })
})

/* ------------------------------------------------------------------ */
/*  get() — online + caching                                         */
/* ------------------------------------------------------------------ */

describe('get() — online', () => {
  it('fetches and caches data for cacheable paths', async () => {
    const books = [{ id: '1', title: 'Book A' }]
    globalThis.fetch = mockFetchOk(books)

    const result = await api.getBooks()

    expect(result).toEqual(books)
    // /books is in CACHEABLE list — cache.set should be called
    expect(mockCache.set).toHaveBeenCalledWith(expect.any(String), books)
  })

  it('does not cache non-cacheable paths', async () => {
    globalThis.fetch = mockFetchOk([])

    await api.getHistory()

    // /history is NOT in CACHEABLE list
    expect(mockCache.set).not.toHaveBeenCalled()
  })
})

describe('get() — offline', () => {
  beforeEach(() => {
    mockIsOnline.value = false
  })

  it('returns cached data for cacheable paths when offline', async () => {
    const cachedBooks = [{ id: '1', title: 'Cached' }]
    mockCache.get.mockReturnValue(cachedBooks)

    const result = await api.getBooks()

    expect(result).toEqual(cachedBooks)
    expect(mockCache.get).toHaveBeenCalled()
    // Should NOT call fetch when returning cached data
    globalThis.fetch = vi.fn()
    // (fetch was not set, so if it were called it would fail)
  })

  it('falls through to fetch for cacheable paths with no cache', async () => {
    mockCache.get.mockReturnValue(null)
    globalThis.fetch = mockFetchOk([])

    // Cache miss — falls through to network request
    const result = await api.getBooks()
    expect(result).toEqual([])
  })

  it('calls fetch for non-cacheable paths (no cache lookup)', async () => {
    globalThis.fetch = mockFetchOk([])

    // /history is not cacheable — goes straight to fetch even offline
    await api.getHistory()
    expect(globalThis.fetch).toHaveBeenCalled()
  })
})

/* ------------------------------------------------------------------ */
/*  post() — online / offline                                        */
/* ------------------------------------------------------------------ */

describe('post() — online', () => {
  it('sends POST request with JSON body', async () => {
    globalThis.fetch = mockFetchOk({ ok: true })

    await api.startSession('book1')

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/sessions/start',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ book: 'book1' }),
        credentials: 'include',
      }),
    )
  })
})

describe('post() — offline', () => {
  it('enqueues to offline queue instead of fetching', async () => {
    mockIsOnline.value = false
    globalThis.fetch = vi.fn()
    expect(await api.stopSession('book1')).toEqual({ ok: true })
    expect(mockQueue.enqueue).toHaveBeenCalledWith('POST', '/api/sessions/stop', { book: 'book1' })
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

/* ------------------------------------------------------------------ */
/*  put() — online / offline                                         */
/* ------------------------------------------------------------------ */

describe('put() — online', () => {
  it('sends PUT request with JSON body', async () => {
    globalThis.fetch = mockFetchOk({ ok: true })

    await api.updateUserSettings({ yearly_goal: 12 })

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/user/settings',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ yearly_goal: 12 }),
        credentials: 'include',
      }),
    )
  })
})

describe('put() — offline', () => {
  beforeEach(() => {
    mockIsOnline.value = false
  })

  it('enqueues to offline queue instead of fetching', async () => {
    globalThis.fetch = vi.fn()

    const result = await api.updateUserSettings({ yearly_goal: 12 })

    expect(result).toEqual({ ok: true })
    expect(mockQueue.enqueue).toHaveBeenCalledWith('PUT', '/api/user/settings', { yearly_goal: 12 })
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

/* ------------------------------------------------------------------ */
/*  del() — online / offline                                         */
/* ------------------------------------------------------------------ */

describe('del() — online', () => {
  it('sends DELETE request', async () => {
    globalThis.fetch = mockFetchOk({ ok: true })

    await api.deleteHistoryEntry(42)

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/history/42',
      expect.objectContaining({
        method: 'DELETE',
        credentials: 'include',
      }),
    )
  })
})

describe('del() — offline', () => {
  beforeEach(() => {
    mockIsOnline.value = false
  })

  it('enqueues to offline queue instead of fetching', async () => {
    globalThis.fetch = vi.fn()

    const result = await api.deleteHistoryEntry(42)

    expect(result).toEqual({ ok: true })
    expect(mockQueue.enqueue).toHaveBeenCalledWith('DELETE', '/api/history/42')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

describe('playback writes on unstable links', () => {
  it('a place is not put off: the next sync knows it was not sent', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(api.setPlaybackPosition('7', { track_index: 2, position: 18 })).rejects.toThrow('Failed to fetch')
    expect(mockQueue.enqueue).not.toHaveBeenCalled()
  })

  it('deleting a place is', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(api.forgetPlaybackPosition('fs:а')).resolves.toEqual({ ok: true })
    expect(mockQueue.enqueue).toHaveBeenCalledWith('DELETE', '/api/books/fs:%D0%B0/playback')
  })

  it('does not enqueue authorization failures', async () => {
    globalThis.fetch = mockFetch401()
    await expect(api.forgetPlaybackPosition('7')).rejects.toThrow('Not authenticated')
    expect(mockQueue.enqueue).not.toHaveBeenCalled()
  })
})

describe('records kept on the device', () => {
  it('without a connection nothing is put off as done: the sync sends it later', async () => {
    mockIsOnline.value = false
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(api.writeRecords({ server: 's', writes: [] })).rejects.toThrow('Failed to fetch')
    expect(mockQueue.enqueue).not.toHaveBeenCalled()
  })
})

describe('a server that keeps silent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    globalThis.fetch = vi.fn(
      (_url, options) =>
        new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal!.reason))
        }),
    )
  })
  afterEach(() => vi.useRealTimers())

  it('after a few seconds the answer from last time is shown', async () => {
    mockCache.get.mockReturnValue([{ id: '1' }])
    const books = api.getBooks()
    await vi.advanceTimersByTimeAsync(4_000)
    await expect(books).resolves.toEqual([{ id: '1' }])
    await vi.advanceTimersByTimeAsync(20_000)
  })

  it('with nothing to show, the reading ends with an error', async () => {
    const books = api.getBooks().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await books).toMatchObject({ name: 'TimeoutError' })
  })
})
