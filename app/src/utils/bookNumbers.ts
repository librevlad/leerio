/**
 * Books of the catalog are known by their numbers, and another server gives the same book another number. Its folder
 * is the same everywhere: by it what a listener keeps about a book follows the book.
 */
import type { Book } from '../types'

export type KnownBook = Pick<Book, 'id' | 'folder' | 'title' | 'author'> & Partial<Pick<Book, 'category'>>

/** A book this server does not have: its number is another book's now, or may become one's */
const ABSENT = 'was:'
export const isAbsentBook = (bookId: string) => bookId.startsWith(ABSENT)

/**
 * Old number → the new one, of the `known` books that `catalog` has under another number. A number of `another`
 * server means nothing in this one, of the same server it stays the book's for as long as it is no other book's.
 */
export function movedBooks(known: KnownBook[], catalog: KnownBook[], another = false): Map<string, string> {
  const isNumbered = ({ id }: KnownBook) => /^\d+$/.test(id)
  const numbered = catalog.filter(isNumbered)
  const inFolders = (books: KnownBook[]) => {
    const folders = new Map<string, KnownBook[]>()
    for (const book of books) folders.set(book.folder, [...(folders.get(book.folder) ?? []), book])
    return folders
  }
  const there = inFolders(numbered)
  const here = inFolders(known.filter(isNumbered))
  const byNumber = new Map(numbered.map((book) => [book.id, book]))
  const moved = new Map<string, string>()
  for (const book of known) {
    const { id, folder, category } = book
    if (!folder || !(isAbsentBook(id) || isNumbered(book))) continue
    // Folders of two categories may have one name
    const alone = (here.get(folder)?.length ?? 0) < 2
    const found = there.get(folder) ?? []
    const now = alone && found.length === 1 ? found[0] : found.find((book) => book.category === category)
    const taken = byNumber.get(id)
    if (now) {
      if (now.id !== id) moved.set(id, now.id)
    } else if (!isAbsentBook(id) && (another || (taken && taken.folder !== folder))) {
      moved.set(id, ABSENT + (alone ? folder : `${category}/${folder}`))
    }
  }
  return moved
}
