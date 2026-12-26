/** Going over to the numbers another server gives the books (utils/serverNumbers), whatever the app was doing */
import { api } from '../api'
import type { Book } from '../types'
import { ApiError } from '../utils/apiError'
import { exclusive } from '../utils/exclusive'
import { catchUp, endSession, resumeSession, replacedElsewhere, SessionEnded } from '../utils/sessionAccount'
import { goBy, goByForNow, isSameServer, onAnotherServer, serverHere } from '../utils/serverNumbers'
import { stopAccountWork } from './useAccountData'
import { finishRenumbering, renumber, useLocalData } from './useLocalData'

const local = useLocalData()

/** The screens and the player hold the former numbers: the app opens anew, on the same book */
function openAnew(moved?: Map<string, string>) {
  const { pathname, search } = window.location
  const [, was] = /^\/book\/([^/]+)$/.exec(pathname) ?? []
  const now = was && moved?.get(decodeURIComponent(was))
  // The name of a book this server does not have may look like that of a file, which the phone would go and look for
  if (now) window.history.replaceState(null, '', /^\d+$/.test(now) ? `/book/${now}${search}` : '/my-library')
  window.location.reload()
}

/** `books` — the whole catalog of `server`. Rejects when the app is about to open anew. */
export function takeCatalog(books: Book[], server = serverHere()): Promise<void> {
  return exclusive('leerio-account', async () => {
    if (await finishRenumbering()) {
      openAnew()
      throw new SessionEnded()
    }
    if (replacedElsewhere()) throw new SessionEnded() // it opens anew by itself
    const taken = await local.setBooks(books, server).catch((e: unknown) => {
      if (e instanceof SessionEnded || !(serverHere() === null || isSameServer(serverHere(), server))) throw e
      return 'refused' as const
    })
    // Without a storage there is still the server's side of the app
    if (taken === 'refused') return goByForNow(server)
    if (taken) return goBy(server)

    stopAccountWork()
    // What has just been typed is on its way to the storage
    await exclusive('leerio-records', async () => {})
    await endSession()
    let moved: Map<string, string>
    try {
      moved = await renumber(books, server)
    } catch (e) {
      catchUp()
      resumeSession()
      throw e
    }
    openAnew(moved)
    throw new SessionEnded()
  })
}

const askCatalog = () =>
  api.getCatalog().catch((e) => {
    // An earlier version of the server, which has yet to be updated: a book is not missing there
    throw e instanceof ApiError && e.status === 404 ? new ApiError(503, e.message) : e
  })

let meeting: Promise<void> | null = null

export function meetServer(): Promise<void> {
  meeting ??= askCatalog()
    .then(({ server, books }) => takeCatalog(books, server))
    .finally(() => (meeting = null))
  return meeting
}
onAnotherServer(meetServer)

/** A server book that was opened or listened to: it may be missing in the public catalog */
export async function rememberBook(book: Book): Promise<void> {
  // The number was another book's when the catalog came last
  if (!(await local.rememberBook(book))) await meetServer()
}

/** The book as the server has it now. Nothing is shown or written under its number before that is known to be its own */
export async function openBook(id: string): Promise<Book> {
  const book = await api.getBook(id)
  await rememberBook(book).catch(unlessEnded)
  return book
}

/** The storage may refuse: the book is there all the same */
export function unlessEnded(e: unknown) {
  if (e instanceof SessionEnded) throw e
}
