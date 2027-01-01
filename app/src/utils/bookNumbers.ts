/**
 * Books of the catalog are known by their numbers, and another server gives the same book another number. Its `key`
 * comes from its place in the library and is the same everywhere: by it what a listener keeps about a book follows the
 * book. Of a book met by an earlier version no more than the category and the folder is known.
 */
import type { Book } from '../types'

export type KnownBook = Pick<Book, 'id' | 'folder' | 'title' | 'author'> & Partial<Pick<Book, 'category' | 'key'>>

/** A book this server does not have: its number is another book's now, or may become one's */
const ABSENT = 'was:'
export const isAbsentBook = (bookId: string) => bookId.startsWith(ABSENT)

/** Uploaded, narrated on the server or copied to it: its chapters are known by their files */
export const isUploadedBook = (bookId: string) => bookId.startsWith('ub:')

const isNumbered = ({ id }: KnownBook) => /^\d+$/.test(id)
const shelfOf = ({ category = '', folder }: KnownBook) => `${category}/${folder}`

/** Of two books that have one number here, as far as can be told */
export const maySame = (a: KnownBook, b: KnownBook) => (a.key && b.key ? a.key === b.key : a.folder === b.folder)

function countBy(books: KnownBook[], of: (book: KnownBook) => string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const book of books) counts.set(of(book), (counts.get(of(book)) ?? 0) + 1)
  return counts
}

/**
 * Old number → the new one, of the `known` books that `catalog` has under another number. A number of `another`
 * server means nothing in this one, of the same server it stays the book's for as long as it is no other book's.
 * Where two books look the same none is taken for the other: records that wait can still be found, mixed ones cannot
 * be told apart.
 */
export function movedBooks(known: KnownBook[], catalog: KnownBook[], another = false): Map<string, string> {
  const there = catalog.filter(isNumbered)
  const byNumber = new Map(there.map((book) => [book.id, book]))
  const byKey = new Map(there.flatMap((book) => (book.key ? [[book.key, book] as const] : [])))
  const byShelf = new Map(there.map((book) => [shelfOf(book), book]))
  // In one order, whoever asks: the records of a book and its sound get the same name
  const here = known
    .filter((book) => book.folder && (isAbsentBook(book.id) || isNumbered(book)))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  // One book may be known by a number and as an absent one
  const apart = [...new Map(here.map((book) => [book.key ?? book.id, book])).values()]
  const alike = [apart, there].map((books) => ({
    onShelf: countBy(books, shelfOf),
    inFolder: countBy(books, (book) => book.folder),
  }))
  const byFolder = new Map(there.map((book) => [book.folder, book]))
  const isOnly = (by: 'onShelf' | 'inFolder', name: string) => alike.every((counts) => (counts[by].get(name) ?? 0) < 2)

  function find(book: KnownBook): KnownBook | undefined {
    const same = book.key ? byKey.get(book.key) : undefined
    if (same) return same
    const near = byShelf.get(shelfOf(book))
    if (near && !(near.key && book.key) && isOnly('onShelf', shelfOf(book))) return near
    if (!book.category && !book.key && isOnly('inFolder', book.folder) && byFolder.has(book.folder))
      return byFolder.get(book.folder)
    const taken = another ? undefined : byNumber.get(book.id)
    // On the server itself a book may be put into another category
    const isIt = taken && maySame(book, taken) && (shelfOf(book) === shelfOf(taken) || isOnly('inFolder', book.folder))
    return isIt ? taken : undefined
  }

  const moved = new Map<string, string>()
  const waiting = new Map(here.filter(({ id }) => isAbsentBook(id)).map((book) => [book.id, book]))
  for (const book of here) {
    const now = find(book)
    if (now) {
      if (now.id !== book.id) moved.set(book.id, now.id)
    } else if (isNumbered(book) && (another || byNumber.has(book.id))) {
      const name = ABSENT + (book.key ?? shelfOf(book))
      const met = waiting.get(name)
      const id = met && !(met.key && met.key === book.key) ? `${name}#${book.id}` : name
      waiting.set(id, book)
      moved.set(book.id, id)
    }
  }
  return moved
}
