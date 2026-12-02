import { describe, expect, it } from 'vitest'
import { listeningMarkdown } from './shareListening'

describe('listening note export', () => {
  it('retains source, chapter, timestamp and user-authored note', () => {
    expect(
      listeningMarkdown({ title: 'Книга', author: 'Автор', chapter: 'Глава 2', seconds: 3661, note: 'Мысль' }),
    ).toBe('**Книга**\nАвтор\nГлава 2 · 01:01:01\nМысль\n— Leerio')
  })
})
