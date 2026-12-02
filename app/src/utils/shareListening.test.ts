import { afterEach, describe, expect, it, vi } from 'vitest'
import { listeningMarkdown, shareListening } from './shareListening'

const { share } = vi.hoisted(() => ({ share: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({ share }),
}))

const note = { title: 'Книга', author: 'Автор', chapter: 'Глава 2', seconds: 3661, note: 'Мысль' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('independent listening note export', () => {
  it('retains source, chapter, timestamp and user-authored note', () => {
    expect(listeningMarkdown(note)).toBe('**Книга**\nАвтор\nГлава 2 · 01:01:01\nМысль\n— Leerio')
  })

  it('shares locally without contacting any server or integration', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    await expect(shareListening(note)).resolves.toBe('shared')
    expect(fetch).not.toHaveBeenCalled()
    expect(share).toHaveBeenCalledWith({ text: listeningMarkdown(note) })
  })
})

it('does not invent a timestamp for a text-only memory', () => {
  expect(listeningMarkdown({ title: 'Book', author: '', chapter: '', note: 'A thought' })).toBe(
    '**Book**\nA thought\n— Leerio',
  )
})
