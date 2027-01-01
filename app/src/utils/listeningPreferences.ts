import { STORAGE } from '../constants/storage'

function validRate(value: number): boolean {
  return Number.isFinite(value) && value >= 0.25 && value <= 4
}

/** Device-local preference: a book override never changes the default for other books. */
export function bookRate(bookId?: string): number {
  try {
    const specific = bookId ? Number(localStorage.getItem(STORAGE.BOOK_RATE_PREFIX + bookId)) : 0
    const fallback = Number(localStorage.getItem(STORAGE.PLAYBACK_RATE))
    return validRate(specific) ? specific : validRate(fallback) ? fallback : 1
  } catch {
    return 1
  }
}

export function saveBookRate(bookId: string | undefined, rate: number): void {
  if (!validRate(rate)) return
  try {
    localStorage.setItem(bookId ? STORAGE.BOOK_RATE_PREFIX + bookId : STORAGE.PLAYBACK_RATE, String(rate))
  } catch {
    // Full storage must not interrupt playback.
  }
}

/** A speed chosen for this very book, whatever it is for the others */
export const isOwnRate = (bookId?: string) =>
  !!bookId && validRate(Number(localStorage.getItem(STORAGE.BOOK_RATE_PREFIX + bookId)))

export const forgetBookRate = (bookId: string) => localStorage.removeItem(STORAGE.BOOK_RATE_PREFIX + bookId)

/** Only explicit manual resumes use this, not audio focus gain or track changes. */
export function rewindAfterPause(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 60_000) return 0
  if (elapsedMs < 5 * 60_000) return 3
  if (elapsedMs < 30 * 60_000) return 8
  return 15
}
