import { afterEach, describe, expect, it, vi } from 'vitest'
import { listeningText, shareListening } from './shareListening'

const { share, env } = vi.hoisted(() => ({ share: vi.fn().mockResolvedValue(undefined), env: { native: true } }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native },
  registerPlugin: () => ({ share }),
}))

const note = { title: 'Книга', author: 'Автор', chapter: 'Глава 2', seconds: 3661, note: 'Мысль' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  env.native = true
})

describe('independent listening note export', () => {
  it('retains source, chapter, timestamp and user-authored note', () => {
    expect(listeningText(note)).toBe('Книга\nАвтор\nГлава 2 · 01:01:01\nМысль\n— Leerio')
  })

  it('shares locally without contacting any server or integration', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    await expect(shareListening(note)).resolves.toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
    expect(share).toHaveBeenCalledWith({ text: listeningText(note) })
  })
})

describe('the share sheet of the browser', () => {
  const answers = (e: unknown) => {
    env.native = false
    vi.stubGlobal('navigator', { share: vi.fn().mockRejectedValue(e) })
    return shareListening(note)
  }

  it('closed by the person is no failure', async () => {
    await expect(answers(new DOMException('Share canceled', 'AbortError'))).resolves.toBeUndefined()
  })

  it('that did not open is one', async () => {
    await expect(answers(new DOMException('', 'NotAllowedError'))).rejects.toThrow()
  })
})

it('does not invent a timestamp for a text-only memory', () => {
  expect(listeningText({ title: 'Book', author: '', chapter: '', note: 'A thought' })).toBe('Book\nA thought\n— Leerio')
})
