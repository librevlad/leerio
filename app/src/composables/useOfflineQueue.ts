import { onReconnectPermanent } from './useNetwork'
import { STORAGE } from '../constants/storage'
import { ANOTHER_SERVER } from '../utils/serverNumbers'
import { appHeaders, sessionAccount, withinSession } from '../utils/sessionAccount'

export interface QueuedRequest {
  method: string
  url: string
  body?: string
  account?: string | null
  id?: string
}

/** A refusal that can pass: signed out, another person's cookie, numbers of another server, too slow, too often */
const WORTH_REPEATING = [401, 408, 409, ANOTHER_SERVER, 425, 426, 429]
const refusedForGood = (status: number) => status >= 400 && status < 500 && !WORTH_REPEATING.includes(status)

const STORAGE_KEY = STORAGE.OFFLINE_QUEUE

function loadQueue(): QueuedRequest[] {
  try {
    const queue = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as QueuedRequest[]
    // Earlier versions did not number them
    return queue.map((r, i) => ({ ...r, id: r.id ?? `old-${i}-${r.method} ${r.url}` }))
  } catch {
    return []
  }
}

const BOOK_IN = /(\/api\/(?:books|user\/(?:book-status|rating))\/)([^/]+)/

export const bookIn = ({ url }: QueuedRequest) => decodeURIComponent(BOOK_IN.exec(url)?.[2] ?? '')

/** The same request, by the number the book has now */
export const renumberedRequest = (r: QueuedRequest, now: (bookId: string) => string): QueuedRequest => ({
  ...r,
  url: r.url.replace(BOOK_IN, (_, path: string, id: string) => {
    return path + encodeURIComponent(now(decodeURIComponent(id))).replace(/%3A/g, ':')
  }),
})

/** The requests that wait, with the numbers books have from now on; `now` — of a book of that account */
export function renumberedQueue(now: (bookId: string, account: string) => string): string {
  return JSON.stringify(loadQueue().map((r) => renumberedRequest(r, (id) => now(id, r.account ?? ''))))
}

/** What waits for `account` to be back */
export const queueOf = (account: string) => loadQueue().filter((r) => (r.account ?? '') === account)

/** Put aside with the rest of a person's data, the requests come back by the numbers of here */
export function takeQueue(requests: QueuedRequest[]) {
  if (!requests.length) return
  const ids = new Set(requests.map(({ id }) => id))
  saveQueue([...loadQueue().filter(({ id }) => !ids.has(id)), ...requests])
}

function saveQueue(queue: QueuedRequest[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(queue))
}

/** Null for a guest, as earlier versions kept it */
const accountId = () => sessionAccount() || null

let replayRegistered = false
let replaying: Promise<void> | null = null

const isAbout = (r: QueuedRequest, url: string) =>
  r.method !== 'POST' && r.url === url && (r.account ?? null) === accountId()

export function useOfflineQueue() {
  /** A newer value is on its way to the server: the one kept from offline must not come after it */
  function forget(url: string) {
    const queue = loadQueue()
    if (queue.some((r) => isAbout(r, url))) saveQueue(queue.filter((r) => !isAbout(r, url)))
  }

  /** Something this person changed offline under this address has not reached the server */
  const waiting = (path: string) => loadQueue().some((r) => (r.account ?? null) === accountId() && r.url.includes(path))

  /** What waits under addresses like `path`; `drop` once it has been dealt with otherwise */
  const find = (path: RegExp) => loadQueue().filter((r) => (r.account ?? null) === accountId() && path.test(r.url))
  const drop = (requests: QueuedRequest[]) => {
    const ids = new Set(requests.map(({ id }) => id))
    saveQueue(loadQueue().filter(({ id }) => !ids.has(id)))
  }

  function enqueue(method: string, url: string, body?: unknown) {
    const queue = loadQueue()
    const account = accountId()
    const item = { method, url, body: body ? JSON.stringify(body) : undefined, account, id: crypto.randomUUID() }
    // Setting a value or removing it: only the last word on it counts
    saveQueue([...(method === 'POST' ? queue : queue.filter((r) => !isAbout(r, url))), item])
  }

  function replay(): Promise<void> {
    if (replaying) return replaying
    if (!navigator.onLine) return Promise.resolve()
    replaying = (async () => {
      const account = accountId()
      const tried = new Set<string>()
      // Read anew each time: a value changed meanwhile must not be followed by its older one
      const next = () => loadQueue().find((r) => (r.account ?? null) === account && !tried.has(r.id!))
      for (let req = next(); req && accountId() === account; req = next()) {
        const { id, method, url, body } = req
        tried.add(id!)
        try {
          const res = await withinSession(() =>
            fetch(url, {
              method,
              headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...appHeaders() },
              credentials: 'include',
              body,
            }),
          )
          // Only now: a request the app was killed with must not be lost
          if (res.ok || refusedForGood(res.status)) saveQueue(loadQueue().filter((r) => r.id !== id))
        } catch {
          /* Kept for the next reconnect. */
        }
      }
    })().finally(() => {
      replaying = null
    })
    return replaying
  }

  if (!replayRegistered) {
    replayRegistered = true
    onReconnectPermanent(() => replay())
  }

  return { enqueue, forget, waiting, find, drop, replay }
}
