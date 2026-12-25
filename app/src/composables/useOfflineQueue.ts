import { onReconnectPermanent } from './useNetwork'
import { STORAGE } from '../constants/storage'
import { accountHeader, sessionAccount, withinSession } from '../utils/sessionAccount'

interface QueuedRequest {
  method: string
  url: string
  body?: string
  account?: string | null
  id?: string
}

/** Sent again, it would get the same answer */
const REFUSED_FOR_GOOD = [400, 404, 409, 422]

const STORAGE_KEY = STORAGE.OFFLINE_QUEUE

function loadQueue(): QueuedRequest[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
  } catch {
    return []
  }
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

  /** Something this person changed offline has not reached the server */
  const waiting = () => loadQueue().some((r) => (r.account ?? null) === accountId())

  function enqueue(method: string, url: string, body?: unknown) {
    const queue = loadQueue()
    const account = accountId()
    const item = { method, url, body: body ? JSON.stringify(body) : undefined, account, id: crypto.randomUUID() }
    // Setting a value or removing it: only the last word on it counts
    if (method !== 'POST' && !replaying) {
      saveQueue([...queue.filter((r) => !isAbout(r, url)), item])
    } else {
      queue.push(item)
      saveQueue(queue)
    }
  }

  function replay(): Promise<void> {
    if (replaying) return replaying
    if (!navigator.onLine) return Promise.resolve()
    replaying = (async () => {
      // Never clear unacknowledged requests before sending: a process kill would lose them.
      const batch = loadQueue()
      const account = accountId()
      let kept = 0
      for (const req of batch) {
        if ((req.account ?? null) !== account || accountId() !== account) {
          kept++
          continue
        }
        let acknowledged = false
        try {
          const res = await withinSession(() =>
            fetch(req.url, {
              method: req.method,
              headers: { ...(req.body ? { 'Content-Type': 'application/json' } : {}), ...accountHeader() },
              credentials: 'include',
              body: req.body,
            }),
          )
          acknowledged = res.ok || REFUSED_FOR_GOOD.includes(res.status)
        } catch {
          /* Keep the request for the next reconnect. */
        }
        if (acknowledged) {
          const current = loadQueue()
          const index = req.id ? current.findIndex((r) => r.id === req.id) : kept
          if (index >= 0) current.splice(index, 1)
          saveQueue(current)
        } else {
          kept++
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

  return { enqueue, forget, waiting, replay }
}
