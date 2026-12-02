import { onReconnectPermanent } from './useNetwork'
import { STORAGE } from '../constants/storage'

interface QueuedRequest {
  method: string
  url: string
  body?: string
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

let replayRegistered = false
let replaying: Promise<void> | null = null

export function useOfflineQueue() {
  function enqueue(method: string, url: string, body?: unknown) {
    const queue = loadQueue()
    const item = { method, url, body: body ? JSON.stringify(body) : undefined }
    // Playback is an absolute, timestamped position, not an append-only event.
    if (method === 'PUT' && url.endsWith('/playback') && !replaying) {
      saveQueue([...queue.filter((r) => r.method !== method || r.url !== url), item])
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
      let kept = 0
      for (const req of batch) {
        let acknowledged = false
        try {
          const res = await fetch(req.url, {
            method: req.method,
            headers: req.body ? { 'Content-Type': 'application/json' } : undefined,
            credentials: 'include',
            body: req.body,
          })
          acknowledged = res.ok || res.status === 409
        } catch {
          /* Keep the request for the next reconnect. */
        }
        if (acknowledged) {
          const current = loadQueue()
          current.splice(kept, 1)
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
