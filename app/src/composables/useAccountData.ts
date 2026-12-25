/**
 * What a person did with the server's books on this device (place, progress, statuses, bookmarks,
 * notes, quotes, collections) belongs to that person. When someone else signs in, or the person
 * signs out, it is put aside whole and comes back with their next sign-in, unsent changes included.
 *
 * Books kept on the device itself, and everything about them, stay with the device.
 */
import { STORAGE } from '../constants/storage'
import { endSession, onReplacedElsewhere, sessionAccount, startSession, whileSwitching } from '../utils/sessionAccount'
import {
  addAccountData,
  clearAccountData,
  deleteAccountStash,
  readAccountData,
  readAccountStash,
  useLocalData,
  writeAccountStash,
} from './useLocalData'

const beforeSwitch: (() => void)[] = []

/** Runs while the leaving person's data is still in place: stop what keeps writing it. */
export function onAccountLeaving(callback: () => void) {
  beforeSwitch.push(callback)
}

function stopAccountWork() {
  for (const callback of beforeSwitch) callback()
}

/** '' — a guest's. Installs from before owners were recorded: the last one signed in, or the one who signed out */
async function dataOwner(): Promise<string> {
  const known = sessionAccount()
  if (known !== null) return known
  try {
    const user = JSON.parse(localStorage.getItem(STORAGE.USER) || 'null') as { user_id?: string } | null
    if (user?.user_id) return user.user_id
  } catch {
    /* no one is signed in */
  }
  const settings = await useLocalData()
    .getSettings()
    .catch(() => undefined)
  return (settings as { user_id?: string } | undefined)?.user_id ?? ''
}

/** What was put aside comes back. It is given up only when it is in place: a stop half-way repeats it. */
async function restore(account: string) {
  const saved = await readAccountStash(account)
  if (!saved) return
  await addAccountData(saved)
  await deleteAccountStash(account)
}

/** The leaving person's data is put aside by now */
async function finishSwitch(to: string) {
  await clearAccountData()
  if (to) await restore(to)
  startSession(to)
  localStorage.removeItem(STORAGE.DATA_SWITCH)
}

async function claim(account: string): Promise<boolean> {
  // Stopped half-way last time: finish from there
  const unfinished = localStorage.getItem(STORAGE.DATA_SWITCH)
  if (unfinished !== null) await finishSwitch(unfinished)

  const owner = await dataOwner()
  if (owner === account || !owner) {
    // What a guest did becomes theirs, next to what they left here before
    startSession(account)
    if (account) await restore(account).catch((e) => console.warn('[account] saved data not restored yet:', e))
    return unfinished !== null
  }
  stopAccountWork()
  await endSession()
  await restore(owner)
  await writeAccountStash(owner, await readAccountData())
  localStorage.setItem(STORAGE.DATA_SWITCH, account)
  await finishSwitch(account)
  return true
}

let running: Promise<unknown> = Promise.resolve()

/** One window at a time */
const alone = <T>(work: () => Promise<T>): Promise<T> =>
  navigator.locks ? (navigator.locks.request('leerio-account', work) as Promise<T>) : work()

/**
 * Make the device's data `account`'s ('' — a guest's). Returns true when someone else's data was
 * in place, so whatever the screens still hold in memory is not theirs.
 */
export function claimAccountData(account: string): Promise<boolean> {
  const result = running.then(() => alone(() => whileSwitching(() => claim(account))))
  running = result.catch(() => {})
  return result
}

/** A change of hands the app was killed in the middle of */
export async function finishInterruptedSwitch(): Promise<void> {
  if (localStorage.getItem(STORAGE.DATA_SWITCH) === null) return
  await alone(() =>
    whileSwitching(async () => {
      const unfinished = localStorage.getItem(STORAGE.DATA_SWITCH)
      if (unfinished !== null) await finishSwitch(unfinished)
    }),
  )
}

// This window still holds the previous person's screens
onReplacedElsewhere(() => {
  stopAccountWork()
  window.location.reload()
})

/** No one is signed in, and it is not known yet whose data is here */
export async function settleOwner(): Promise<void> {
  if (sessionAccount() === null) startSession(await dataOwner())
}
