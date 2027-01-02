import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('./useNetwork', () => ({
  useNetwork: () => ({
    isOnline: { value: true },
    onReconnect: vi.fn(),
  }),
  onReconnectPermanent: vi.fn(),
}))

import { api } from '../api'
import { startSession } from '../utils/sessionAccount'
import { useOfflineQueue } from './useOfflineQueue'

describe('useOfflineQueue', () => {
  beforeEach(() => {
    localStorage.clear()
    startSession('')
    vi.restoreAllMocks()
  })

  it('enqueue() persists to localStorage', () => {
    const q = useOfflineQueue()
    q.enqueue('POST', '/api/test', { data: 1 })

    const stored = JSON.parse(localStorage.getItem('leerio_offline_queue') || '[]')
    expect(stored).toHaveLength(1)
    expect(stored[0].method).toBe('POST')
    expect(stored[0].url).toBe('/api/test')
    expect(stored[0].body).toBe('{"data":1}')
  })

  it('enqueue() accumulates multiple items', () => {
    const q = useOfflineQueue()
    q.enqueue('POST', '/api/a')
    q.enqueue('PUT', '/api/b', { x: 2 })

    const stored = JSON.parse(localStorage.getItem('leerio_offline_queue') || '[]')
    expect(stored).toHaveLength(2)
  })

  it('replay() calls fetch for each queued item', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
    const q = useOfflineQueue()
    q.enqueue('POST', '/api/a', { x: 1 })
    q.enqueue('PUT', '/api/b')

    await q.replay()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy).toHaveBeenCalledWith('/api/a', expect.objectContaining({ method: 'POST' }))
    expect(fetchSpy).toHaveBeenCalledWith('/api/b', expect.objectContaining({ method: 'PUT' }))
  })

  it('replay() re-queues failed items', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response()).mockRejectedValueOnce(new Error('network'))

    const q = useOfflineQueue()
    q.enqueue('POST', '/api/ok')
    q.enqueue('POST', '/api/fail')

    await q.replay()
    const remaining = JSON.parse(localStorage.getItem('leerio_offline_queue') || '[]')
    expect(remaining).toHaveLength(1)
    expect(remaining[0].url).toBe('/api/fail')
  })

  it('replay() clears queue on full success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
    const q = useOfflineQueue()
    q.enqueue('POST', '/api/a')

    await q.replay()
    const remaining = JSON.parse(localStorage.getItem('leerio_offline_queue') || '[]')
    expect(remaining).toHaveLength(0)
  })

  it('keeps requests durable during replay and joins concurrent replay calls', async () => {
    let complete: (value: Response) => void = () => {}
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(new Promise((resolve) => (complete = resolve)))
      .mockResolvedValue(new Response())
    const q = useOfflineQueue()
    q.enqueue('PUT', '/api/books/1/playback', { position: 10 })
    const first = q.replay()
    const second = q.replay()
    expect(JSON.parse(localStorage.getItem('leerio_offline_queue') || '[]')).toHaveLength(1)
    q.enqueue('PUT', '/api/books/2/playback', { position: 20 })
    complete(new Response())
    await Promise.all([first, second])
    // The one added meanwhile goes too, each of them once
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(q.waiting('/api/')).toBe(false)
  })

  it('does not replay a previous account’s changes into a new account', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
    const q = useOfflineQueue()
    startSession('old')
    q.enqueue('PUT', '/api/books/1/playback', { position: 20 })
    startSession('new')
    await q.replay()
    expect(fetchSpy).not.toHaveBeenCalled()
    startSession('old')
    await q.replay()
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/books/1/playback',
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Leerio-Account': 'old' }) }),
    )
  })

  it('keeps the last word on a value, and gives it up for a newer one sent directly', async () => {
    const q = useOfflineQueue()
    q.enqueue('PUT', '/api/user/book-status/7', { status: 'done' })
    q.enqueue('DELETE', '/api/user/book-status/7')
    q.enqueue('POST', '/api/user/bookmarks/7', { track: 1 })
    const kept = () =>
      JSON.parse(localStorage.getItem('leerio_offline_queue')!).map((r: { method: string }) => r.method)
    expect(kept()).toEqual(['DELETE', 'POST'])
    q.forget('/api/user/book-status/7')
    expect(kept()).toEqual(['POST'])
    expect(q.waiting('/api/')).toBe(true)
  })

  it('an entry of the history that was put back is not deleted by the request that still waits', async () => {
    const q = useOfflineQueue()
    q.enqueue('DELETE', '/api/history/42')
    q.enqueue('DELETE', '/api/history/421')
    // The server has not heard of the deletion: there is nothing to put back
    const unheard = new Response('{"detail":"Entry not found"}', { status: 404 })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(unheard)
    await expect(api.restoreHistoryEntry(42)).resolves.toEqual({ ok: true })
    expect(q.find(/history/).map(({ url }) => url)).toEqual(['/api/history/421'])
    vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 404 }))
    await expect(api.restoreHistoryEntry(42)).rejects.toMatchObject({ status: 404 })
  })

  it('what the server refuses for good does not hold the rest', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    const q = useOfflineQueue()
    q.enqueue('PUT', '/api/books/99/progress', { pct: 5 })
    await q.replay()
    expect(q.waiting('/api/')).toBe(false)
  })

  it('a value changed while the queue is being sent is not followed by its older one', async () => {
    const sent: string[] = []
    let answer: (value: Response) => void = () => {}
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      sent.push(String(url))
      return new Promise((resolve) => (answer = resolve))
    })
    const q = useOfflineQueue()
    q.enqueue('PUT', '/api/books/7/progress', { pct: 5 })
    q.enqueue('PUT', '/api/user/book-status/7', { status: 'paused' })
    const replay = q.replay()
    q.forget('/api/user/book-status/7')
    answer(new Response())
    await replay
    expect(sent).toEqual(['/api/books/7/progress'])
  })

  it('replay() is a no-op on empty queue', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const q = useOfflineQueue()
    await q.replay()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
