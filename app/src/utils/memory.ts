import type { Bookmark, Quote } from '../types'

export interface MemoryBook {
  id: string
  title: string
  author: string
}

export interface MemoryEntry {
  id: string
  kind: 'note' | 'bookmark' | 'quote'
  bookId?: string
  title: string
  author: string
  text: string
  track?: number
  seconds?: number
  date?: string
}

type Rows = [IDBValidKey, unknown][]

export function collectMemory(
  rows: { notes: Rows; bookmarks: Rows; quotes: Rows },
  books: MemoryBook[],
): MemoryEntry[] {
  const byId = new Map(books.map((book) => [book.id, book]))
  const result: MemoryEntry[] = []
  const source = (id: string) => ({
    bookId: id,
    title: byId.get(id)?.title ?? '',
    author: byId.get(id)?.author ?? '',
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
        kind: 'bookmark',
        ...source(String(key)),
        text: typeof bm.note === 'string' ? bm.note : '',
        track: bm.track,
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
      title: typeof quote.book === 'string' ? quote.book : '',
      author: typeof quote.author === 'string' ? quote.author : '',
      text: quote.text,
      date: typeof quote.ts === 'string' ? quote.ts : undefined,
    })
  }
  return result.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
}

export function searchMemory(entries: MemoryEntry[], query: string): MemoryEntry[] {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase()
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean)
  if (!terms.length) return entries
  return entries.filter((entry) => {
    const haystack = normalize([entry.title, entry.author, entry.text].join(' '))
    return terms.every((term) => haystack.includes(term))
  })
}
