/**
 * Books of the catalog are known by their numbers, and another server gives the same books other ones. What is kept on
 * the device goes by the numbers of one server at a time. Every request says of which, and the server refuses it when
 * that is another one: no answer about another book is taken here, nothing about another book is written there. The app
 * then goes over to the new numbers as a whole (composables/useServerNumbers) and opens anew.
 */
import { STORAGE } from '../constants/storage'
import { ApiError } from './apiError'

/** null — not known: nothing is kept yet, or it was kept by an earlier version */
let server = localStorage.getItem(STORAGE.SERVER)
export const serverHere = () => server
/** What comes after the dot changes with every book that is added there: then its catalog is taken again */
export const isSameServer = (a: string | null, b: string | null) => a?.split('.')[0] === b?.split('.')[0]

/** Of the server the numbers that are here have turned out to belong to */
export function goBy(id: string | null) {
  if (id === null) localStorage.removeItem(STORAGE.SERVER)
  else localStorage.setItem(STORAGE.SERVER, id)
  server = id
}

/** For as long as this window is open: the storage refuses, and what is in it may go by other numbers */
export const goByForNow = (id: string | null) => void (server = id)

/** Changes whenever the numbers that are here begin to mean other books. This window goes by the ones it was opened with */
let numbering = localStorage.getItem(STORAGE.NUMBERING)
const UNDER_WAY = '~'

export function beginNumbering() {
  localStorage.setItem(STORAGE.NUMBERING, UNDER_WAY + crypto.randomUUID())
}
export function endNumbering() {
  const now = localStorage.getItem(STORAGE.NUMBERING)
  if (now?.startsWith(UNDER_WAY)) localStorage.setItem(STORAGE.NUMBERING, now.slice(UNDER_WAY.length))
  numbering = localStorage.getItem(STORAGE.NUMBERING)
  server = localStorage.getItem(STORAGE.SERVER)
}
export const isNumberingUnderWay = () => !!localStorage.getItem(STORAGE.NUMBERING)?.startsWith(UNDER_WAY)
/** What this window knows a book by may be another book's number by now */
export const hasOldNumbers = () => localStorage.getItem(STORAGE.NUMBERING) !== numbering

/** The server's answer to numbers that are not its own */
export const ANOTHER_SERVER = 412

const ATTEMPTS = 3

let meet = async (): Promise<void> => {}
/** `meeting` ends once the numbers here are those of the server that answers now */
export const onAnotherServer = (meeting: () => Promise<void>) => void (meet = meeting)

export async function byNumbersOfHere<T>(ask: () => Promise<T>): Promise<T> {
  if (server === null) await meet()
  // Books may be added there while their list is on its way
  for (let i = 0; ; i++) {
    try {
      return await ask()
    } catch (e) {
      if (i === ATTEMPTS || !(e instanceof ApiError && e.status === ANOTHER_SERVER)) throw e
      await meet()
    }
  }
}
