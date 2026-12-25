import type { BookStatusValue } from '../types'

/** Names of the statuses, the same on the page of a book, on its card, in the filters and in the history */
export const STATUS_LABELS: Record<BookStatusValue, string> = {
  want_to_read: 'book.actionWantToRead',
  reading: 'book.actionListening',
  paused: 'book.actionPaused',
  done: 'book.actionDone',
  rejected: 'book.actionRejected',
}
