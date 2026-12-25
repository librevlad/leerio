import { api } from '../api'
import type { Book, BookStatusValue } from '../types'
import { useAuth } from './useAuth'
import { isCatalogBook } from './useBookmarks'
import { useLocalData } from './useLocalData'
import { useNetwork } from './useNetwork'

/**
 * Status of a book. Kept on the device for every book, and on the server as well for a catalog book of a
 * signed-in listener.
 */
export function useBookStatus() {
  const local = useLocalData()
  const { isLoggedIn } = useAuth()
  const { isOnline } = useNetwork()

  const onServer = (bookId: string) => isLoggedIn.value && isCatalogBook(bookId)

  /** The same books with the statuses this listener gave them */
  async function withStatus(books: Book[]): Promise<Book[]> {
    const kept = await local.getAllBookStatuses().catch(() => null)
    if (!kept) return books
    return books.map((book) =>
      onServer(book.id) && isOnline.value
        ? book
        : { ...book, book_status: kept[book.id]?.status as BookStatusValue | undefined },
    )
  }

  /** The server goes first: when it refuses, nothing changes here either */
  async function saveStatus(bookId: string, status: BookStatusValue | undefined): Promise<void> {
    if (onServer(bookId)) await (status ? api.setBookStatus(bookId, status) : api.removeBookStatus(bookId))
    await (status ? local.setBookStatus(bookId, status) : local.removeBookStatus(bookId))
  }

  return { withStatus, saveStatus }
}
