/**
 * Books of the catalog are known by their numbers, and another server gives the same book another number. Its folder
 * is the same everywhere: by it what a listener keeps about a book follows the book.
 */
import type { Book } from '../types'

export type KnownBook = Pick<Book, 'id' | 'folder' | 'title' | 'author'>

/** A book whose number is another book's now, and which this server does not have */
const ABSENT = 'was:'
export const isAbsentBook = (bookId: string) => bookId.startsWith(ABSENT)

/** Old number → the new one, of the `known` books that `catalog` has under another number */
export function movedBooks(known: KnownBook[], catalog: KnownBook[]): Map<string, string> {
  const byNumber = new Map(catalog.map((book) => [book.id, book]))
  const byFolder = new Map<string, KnownBook | null>()
  for (const book of catalog) byFolder.set(book.folder, byFolder.has(book.folder) ? null : book)
  const moved = new Map<string, string>()
  for (const { id, folder } of known) {
    const taken = byNumber.get(id)
    if (!folder || taken?.folder === folder || !(isAbsentBook(id) || /^\d+$/.test(id))) continue
    const now = byFolder.get(folder)
    if (now) moved.set(id, now.id)
    else if (taken) moved.set(id, ABSENT + folder)
  }
  return moved
}
