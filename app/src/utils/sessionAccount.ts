/**
 * Whose session this window works in: the person whose data is in place on the device.
 *
 * The sign-in cookie does not say it: it is shared by all windows, it outlives a sign-out made offline, and it
 * may already be the next person's when an answer meant for the first one arrives. So
 * - every request names the account ('guest' for no one), and the server refuses it when the cookie is another's;
 * - a session ends before the data changes hands: requests that are still out bring nothing after that;
 * - a window whose data was replaced from another window may not write.
 */
import { ref } from 'vue'
import { STORAGE } from '../constants/storage'

const GUEST = 'guest'

export class SessionEnded extends Error {
  constructor() {
    super('The session has ended')
  }
}

/** User id, '' — a guest, null — an install from before owners were recorded */
const account = ref(localStorage.getItem(STORAGE.DATA_OWNER))
let session = new AbortController()
let switching = false

export const sessionAccount = () => account.value

export function accountHeader(): Record<string, string> {
  return account.value === null ? {} : { 'X-Leerio-Account': account.value || GUEST }
}

/** Another window is putting another person's data in place, or has already done it */
export function replacedElsewhere(): boolean {
  if (switching || account.value === null) return false
  return (
    localStorage.getItem(STORAGE.DATA_SWITCH) !== null || localStorage.getItem(STORAGE.DATA_OWNER) !== account.value
  )
}

export function assertOwnData() {
  if (replacedElsewhere()) throw new SessionEnded()
}

/** `work` of this session: its result is refused once the session has ended */
export function withinSession<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { signal } = session
  if (signal.aborted || replacedElsewhere()) return Promise.reject(new SessionEnded())
  return new Promise<T>((resolve, reject) => {
    const end = () => reject(new SessionEnded())
    signal.addEventListener('abort', end, { once: true })
    work(signal)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', end))
  })
}

const running = new Set<Promise<unknown>>()

/** Work that writes what the server answered: the data does not change hands until it has stopped */
export function tracked<T>(work: Promise<T>): Promise<T> {
  running.add(work)
  const done = () => running.delete(work)
  work.then(done, done)
  return work
}

export async function endSession(): Promise<void> {
  session.abort()
  await Promise.allSettled(running)
}

/** From here on the data in place is `owner`'s */
export function startSession(owner: string) {
  localStorage.setItem(STORAGE.DATA_OWNER, owner)
  account.value = owner
  if (session.signal.aborted) session = new AbortController()
}

/** The data is being replaced by this very window */
export async function whileSwitching<T>(work: () => Promise<T>): Promise<T> {
  switching = true
  try {
    return await work()
  } finally {
    switching = false
  }
}

/** Calls back once another window has finished putting another person's data in place */
export function onReplacedElsewhere(callback: () => void) {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE.DATA_OWNER && e.key !== STORAGE.DATA_SWITCH) return
    if (localStorage.getItem(STORAGE.DATA_SWITCH) === null && replacedElsewhere()) callback()
  })
}
