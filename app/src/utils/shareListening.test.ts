import { afterEach, describe, expect, it, vi } from 'vitest'
import { directJarvisAvailable, jarvisCapture, listeningMarkdown, shareListening } from './shareListening'

const { share } = vi.hoisted(() => ({ share: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({ share }),
}))
vi.mock('../api', () => ({ apiUrl: (path: string) => '/api' + path }))

const note = { title: 'Книга', author: 'Автор', chapter: 'Глава 2', seconds: 3661, note: 'Мысль' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('listening note export', () => {
  it('supports the existing JARVIS Inbox command when explicitly requested', () => {
    expect(jarvisCapture(note)).toBe('+ ' + listeningMarkdown(note))
  })

  it('retains source, chapter, timestamp and user-authored note', () => {
    expect(listeningMarkdown(note)).toBe('**Книга**\nАвтор\nГлава 2 · 01:01:01\nМысль\n— Leerio')
  })

  it('normal sharing works offline without checking or contacting any integration', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    await expect(shareListening(note)).resolves.toBe('shared')
    expect(fetch).not.toHaveBeenCalled()
    expect(share).toHaveBeenCalledWith({ text: listeningMarkdown(note) })
  })

  it('treats disabled, missing and unreachable integrations as unavailable', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: false }) })
      .mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    await expect(directJarvisAvailable()).resolves.toBe(false)
    await expect(directJarvisAvailable()).resolves.toBe(false)
    await expect(directJarvisAvailable()).resolves.toBe(false)
  })

  it('never redirects a failed direct export to an unrelated app', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ enabled: false }) })
    vi.stubGlobal('fetch', fetch)
    await expect(shareListening(note, 'jarvis')).rejects.toThrow('unavailable')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(share).not.toHaveBeenCalled()
  })

  it('only sends a note on an explicit direct action and reports server acknowledgment', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ state: 'queued' }) })
    vi.stubGlobal('fetch', fetch)
    await expect(shareListening(note, 'jarvis')).resolves.toBe('queued')
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/integrations/jarvis/notes',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ text: listeningMarkdown(note) }) }),
    )
    expect(share).not.toHaveBeenCalled()
  })
})
