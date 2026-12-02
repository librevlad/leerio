import { onReconnectPermanent } from './useNetwork'
import { STORAGE } from '../constants/storage'

interface QueuedRequest {
  method: string
  url: string
  body?: string
  account?: string | null
  id?: string
}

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

function accountId(): string | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE.USER) || 'null')
    if (value && typeof value === 'object' && 'user_id' in value && typeof value.user_id === 'string') {
      return value.user_id
    }
  } catch {
    /* No authenticated account. */
  }
  return null
}

let replayRegistered = false
let replaying: Promise<void> | null = null

export function useOfflineQueue() {
  function enqueue(method: string, url: string, body?: unknown) {
    const queue = loadQueue()
    const account = accountId()
    const item = { method, url, body: body ? JSON.stringify(body) : undefined, account, id: crypto.randomUUID() }
    // Playback is an absolute, timestamped position, not an append-only event.
    if (method === 'PUT' && url.endsWith('/playback') && !replaying) {
      saveQueue([...queue.filter((r) => r.method !== method || r.url !== url || r.account !== account), item])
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
          const res = await fetch(req.url, {
            method: req.method,
            headers: {
              ...(req.body ? { 'Content-Type': 'application/json' } : {}),
              ...(req.account ? { 'X-Leerio-Account': req.account } : {}),
            },
            credentials: 'include',
            body: req.body,
          })
          acknowledged = res.ok || res.status === 409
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

  return { enqueue, replay }
}
