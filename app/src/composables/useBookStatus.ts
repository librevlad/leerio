import type { Book, BookStatusValue } from '../types'
import { useAuth } from './useAuth'
import { isCatalogBook } from './useBookmarks'
import { useLocalData } from './useLocalData'
import { useNetwork } from './useNetwork'
import { useRecords } from './useRecords'

/** Status of a book: one of its records, shown in the lists of books as well */
export function useBookStatus() {
  const local = useLocalData()
  const { isLoggedIn } = useAuth()
  const { isOnline } = useNetwork()
  const { saveBookRecord } = useRecords()

  const onServer = (bookId: string) => isLoggedIn.value && isOnline.value && isCatalogBook(bookId)

  /** The same books with the statuses this listener gave them */
  async function withStatus(books: Book[]): Promise<Book[]> {
    const kept = await Promise.all([local.getRecords('statuses'), local.getSyncRows('statuses')]).catch(() => null)
    if (!kept) return books
    const [statuses, rows] = kept
    /** Changed here, and the server has not heard of it */
    const waiting = (id: string) => rows.get(id)?.at !== undefined
    return books.map((book) =>
      onServer(book.id) && !waiting(book.id)
        ? book
        : { ...book, book_status: statuses[book.id] as BookStatusValue | undefined },
    )
  }

  const saveStatus = (bookId: string, status: BookStatusValue | undefined): Promise<void> =>
    saveBookRecord('statuses', bookId, status ?? '')

  return { withStatus, saveStatus }
}
