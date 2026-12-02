import { describe, expect, it } from 'vitest'
import { jarvisCapture, listeningMarkdown } from './shareListening'

describe('listening note export', () => {
  it('uses the existing JARVIS Inbox command, preserving the literal note', () => {
    const note = { title: 'Книга', author: 'Автор', chapter: 'Глава 2', seconds: 3661, note: 'Мысль' }
    expect(jarvisCapture(note)).toBe('+ ' + listeningMarkdown(note))
  })

  it('retains source, chapter, timestamp and user-authored note', () => {
    expect(
      listeningMarkdown({ title: 'Книга', author: 'Автор', chapter: 'Глава 2', seconds: 3661, note: 'Мысль' }),
    ).toBe('**Книга**\nАвтор\nГлава 2 · 01:01:01\nМысль\n— Leerio')
  })
})
