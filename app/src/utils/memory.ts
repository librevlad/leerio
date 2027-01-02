import type { Bookmark, Quote } from '../types'
import { folderBook } from '../composables/useFileScanner'
import { matchesQuery } from './search'

export interface MemoryBook {
  id: string
  title: string
  author: string
}

export interface MemoryEntry {
  id: string
  /** The bookmark or the quote behind the entry; a note is known by its book */
  source?: Bookmark | Quote
  kind: 'note' | 'bookmark' | 'quote'
  bookId?: string
  title: string
  author: string
  text: string
  track?: number
  /** The file of the chapter, where it is known */
  filename?: string
  seconds?: number
  date?: string
}

type Rows = [IDBValidKey, unknown][]

export function collectMemory(
  rows: { notes: Rows; bookmarks: Rows; quotes: Rows },
  books: MemoryBook[],
): MemoryEntry[] {
  const byId = new Map(books.map((book) => [book.id, book]))
  const bookOf = (id: string) => byId.get(id) ?? folderBook(id)
  const result: MemoryEntry[] = []
  const source = (id: string) => ({
    bookId: id,
    title: bookOf(id)?.title ?? '',
    author: bookOf(id)?.author ?? '',
  })
  for (const [key, note] of rows.notes) {
    if (typeof note !== 'string' || !note.trim()) continue
    result.push({ id: 'note:' + String(key), kind: 'note', ...source(String(key)), text: note })
  }
  for (const [key, list] of rows.bookmarks) {
    if (!Array.isArray(list)) continue
    for (const value of list) {
      const bm = value as Bookmark
      if (!bm || !Number.isInteger(bm.track) || bm.track < 0 || !Number.isFinite(bm.time) || bm.time < 0) continue
      result.push({
        id: 'bookmark:' + String(key) + ':' + String(bm.id),
        source: bm,
        kind: 'bookmark',
        ...source(String(key)),
        text: typeof bm.note === 'string' ? bm.note : '',
        track: bm.track,
        filename: typeof bm.filename === 'string' ? bm.filename : undefined,
        seconds: bm.time,
        date: typeof bm.ts === 'string' ? bm.ts : undefined,
      })
    }
  }
  for (const [key, value] of rows.quotes) {
    const quote = value as Quote
    if (!quote || typeof quote.text !== 'string' || !quote.text.trim()) continue
    result.push({
      id: 'quote:' + String(key),
      kind: 'quote',
      source: quote,
      bookId: quote.bookId,
      title: (quote.bookId && byId.get(quote.bookId)?.title) || quote.book || '',
      author: (quote.bookId && byId.get(quote.bookId)?.author) || quote.author || '',
      text: quote.text,
      date: typeof quote.ts === 'string' ? quote.ts : undefined,
    })
  }
  return result.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
}

export function searchMemory(entries: MemoryEntry[], query: string): MemoryEntry[] {
  return entries.filter((entry) => matchesQuery(query, entry.title, entry.author, entry.text))
}
