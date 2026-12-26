import { describe, expect, it } from 'vitest'
import { collectMemory, searchMemory } from './memory'

describe('local memory', () => {
  it('searches real saved notes, bookmarks and quotes across books, never inventing text', () => {
    const entries = collectMemory(
      {
        notes: [['a', 'Маленькі щоденні кроки']],
        bookmarks: [['b', [{ id: 1, track: 2, time: 12, note: 'Японський кайдзен', ts: '2026-01-01' }]]],
        quotes: [['q', { text: 'Small steps', book: 'Practice', author: 'Writer' }]],
      },
      [{ id: 'b', title: 'Книга', author: 'Автор' }],
    )
    expect(entries).toHaveLength(3)
    expect(searchMemory(entries, 'КАЙДЗЕН автор')[0]).toMatchObject({
      bookId: 'b',
      track: 2,
      seconds: 12,
    })
    expect(searchMemory(entries, 'small practice')).toHaveLength(1)
    expect(searchMemory(entries, 'nonexistent')).toEqual([])
  })

  it('names a folder that is not on this device by the folder itself', () => {
    const path = 'Audiobooks/Нэнси Колиер - Мысли.m4b'
    const hex = Array.from(new TextEncoder().encode(path), (b) => b.toString(16).padStart(2, '0')).join('')
    const notes: [string, string][] = [
      ['fs:Роберт Чалдини - Психология влияния', 'а'],
      [`fs:path:${hex}`, 'б'],
      ['lb:1', 'в'],
    ]
    const entries = collectMemory({ notes, bookmarks: [], quotes: [] }, [])
    expect(entries.map(({ title, author }) => [title, author])).toEqual([
      ['Психология влияния', 'Роберт Чалдини'],
      ['Мысли', 'Нэнси Колиер'],
      ['', ''],
    ])
  })

  it('rejects malformed bookmarks and never assigns a guessed source to a quote', () => {
    const entries = collectMemory(
      {
        notes: [],
        bookmarks: [['a', [{ track: -1, time: 0 }, null]]],
        quotes: [['q', { text: 'Text', book: 'Same title' }]],
      },
      [{ id: 'a', title: 'Same title', author: 'Author' }],
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]?.bookId).toBeUndefined()
  })
})
