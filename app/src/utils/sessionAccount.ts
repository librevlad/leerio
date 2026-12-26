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
import { hasOldNumbers, isNumberingUnderWay, serverHere } from './serverNumbers'

const GUEST = 'guest'

export class SessionEnded extends Error {
  constructor() {
    super('The session has ended')
  }
}

/** Never an account: from then on the owner is under `DATA_OWNER_NOW`, where earlier versions do not look */
const MOVED = '#'
const ownerKey = () =>
  localStorage.getItem(STORAGE.DATA_OWNER) === MOVED ? STORAGE.DATA_OWNER_NOW : STORAGE.DATA_OWNER
const ownerHere = () => localStorage.getItem(ownerKey())

/**
 * A window that still has an earlier version open does not know of `NUMBERING`. The data is not its person's for it
 * any more: it writes nothing and opens anew.
 */
export function leaveFormerWindows() {
  const owner = ownerHere()
  if (owner === null) return
  localStorage.setItem(STORAGE.DATA_OWNER_NOW, owner)
  localStorage.setItem(STORAGE.DATA_OWNER, MOVED)
}

/** User id, '' — a guest, null — an install from before owners were recorded */
const account = ref(ownerHere())
let session = new AbortController()
/** Everything of the leaving person has been written down: nothing may be added until the next one is in place */
let closed = false

export const sessionAccount = () => account.value

/** How the app and the server speak: the server refuses an app that writes over what it has not seen */
export const APP_PROTOCOL = { 'X-Leerio-App': '3' }

/** With every request: the way of speaking, whose window it is and whose numbers of books it goes by */
export function appHeaders(): Record<string, string> {
  return {
    ...APP_PROTOCOL,
    ...(account.value !== null && { 'X-Leerio-Account': account.value || GUEST }),
    'X-Leerio-Server': serverHere() ?? '',
  }
}

/** Another window is putting another person's data or other numbers of books in place, or has already done it */
export function replacedElsewhere(): boolean {
  if (hasOldNumbers() || isNumberingUnderWay()) return true
  if (account.value === null) return false
  return localStorage.getItem(STORAGE.DATA_SWITCH) !== null || ownerHere() !== account.value
}

/** What is in place is the data of the person of this window */
export const ownDataInPlace = () => !closed && !replacedElsewhere()

export function assertOwnData() {
  if (!ownDataInPlace()) throw new SessionEnded()
}

/** From here on go by who is in place, whoever it was when this window was opened */
export function catchUp() {
  account.value = ownerHere()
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
  closed = true
}

/** From here on the data in place is `owner`'s */
export function startSession(owner: string) {
  localStorage.setItem(ownerKey(), owner)
  account.value = owner
  resumeSession()
}

/** The data is still the same person's, and was not touched */
export function resumeSession() {
  closed = false
  if (session.signal.aborted) session = new AbortController()
}

/** Calls back once another window has finished putting other data in place */
export function onReplacedElsewhere(callback: () => void) {
  const check = () => {
    if (localStorage.getItem(STORAGE.DATA_SWITCH) === null && !isNumberingUnderWay() && replacedElsewhere()) callback()
  }
  window.addEventListener('storage', (e) => {
    if (
      [STORAGE.DATA_OWNER, STORAGE.DATA_OWNER_NOW, STORAGE.DATA_SWITCH, STORAGE.NUMBERING].some((key) => key === e.key)
    )
      check()
  })
  // "Back" can bring a page left before the change out of the browser's memory
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) check()
  })
}
