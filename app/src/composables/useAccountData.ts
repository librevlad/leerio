/**
 * What a person did with the server's books on this device (place, progress, statuses, bookmarks,
 * notes, quotes, collections) belongs to that person. When someone else signs in, or the person
 * signs out, it is put aside whole and comes back with their next sign-in, unsent changes included.
 *
 * Books kept on the device itself, and everything about them, stay with the device.
 */
import { api } from '../api'
import { STORAGE } from '../constants/storage'
import type { User } from '../types'
import { exclusive } from '../utils/exclusive'
import {
  assertOwnData,
  catchUp,
  endSession,
  onReplacedElsewhere,
  ownDataInPlace,
  replacedElsewhere,
  sessionAccount,
  SessionEnded,
  startSession,
} from '../utils/sessionAccount'
import {
  addAccountData,
  clearAccountData,
  deleteAccountStash,
  emailOf,
  finishRenumbering,
  forgetTimes,
  readAccountData,
  readAccountStash,
  stashedAccounts,
  unsyncedAccountData,
  useLocalData,
  writeAccountStash,
} from './useLocalData'

const beforeSwitch = new Set<() => void>()

/** Runs while the leaving person's data is still in place: stop what keeps writing it. */
export function onAccountLeaving(callback: () => void): () => void {
  beforeSwitch.add(callback)
  return () => void beforeSwitch.delete(callback)
}

export function stopAccountWork() {
  for (const callback of beforeSwitch) callback()
}

const afterSwitch = new Set<() => Promise<void>>()

/** Runs when the leaving person's data is gone from its usual place: what else is kept of them elsewhere goes too */
export const onAccountLeft = (callback: () => Promise<void>) => void afterSwitch.add(callback)

/** The last one signed in */
function lastUser(): Partial<User> {
  try {
    return (JSON.parse(localStorage.getItem(STORAGE.USER) || 'null') as User | null) ?? {}
  } catch {
    return {}
  }
}

/** '' — a guest's. Installs from before owners were recorded: the last one signed in, or the one who signed out */
async function dataOwner(): Promise<string> {
  const known = sessionAccount()
  if (known !== null) return known
  const { user_id } = lastUser()
  if (user_id) return user_id
  const settings = await useLocalData()
    .getSettings()
    .catch(() => undefined)
  return (settings as { user_id?: string } | undefined)?.user_id ?? ''
}

/** What was put aside comes back, and stays put aside as well */
async function bringBack(account: string) {
  const saved = account && (await readAccountStash(account))
  if (saved) await addAccountData(saved)
}

/** The leaving person's data is put aside by now. Stopped at any point, it is done again from the start. */
async function finishSwitch(to: string) {
  await clearAccountData()
  for (const callback of afterSwitch) await callback().catch(() => {})
  await bringBack(to)
  stopAccountWork() // started meanwhile, it would go on as the next one's
  startSession(to)
  localStorage.removeItem(STORAGE.DATA_SWITCH)
  await deleteAccountStash(to)
}

/** `asked` — before the data's turn came: the answer may be about the person another window has replaced since */
async function claim(account: string, asked: boolean): Promise<boolean> {
  const renumbered = await finishRenumbering()
  // Stopped half-way last time: finish from there
  const unfinished = localStorage.getItem(STORAGE.DATA_SWITCH)
  if (unfinished !== null) await finishSwitch(unfinished)

  const behind = replacedElsewhere()
  if (behind) {
    if (asked) throw new SessionEnded()
    stopAccountWork()
    await endSession()
  }
  catchUp()

  const owner = await dataOwner()
  if (owner === account || !owner) {
    // What a guest did becomes theirs, next to what they left here before
    if (account && !owner) await forgetTimes()
    startSession(account)
    try {
      await bringBack(account)
      await deleteAccountStash(account)
    } catch (e) {
      console.warn('[account] saved data not restored yet:', e)
    }
    return renumbered || behind || unfinished !== null
  }
  stopAccountWork()
  await endSession()
  try {
    await bringBack(owner)
    // Earlier versions did not write down whose it is
    const { user_id, email } = lastUser()
    if (user_id === owner && email && localStorage.getItem(STORAGE.DATA_EMAIL) === null) {
      localStorage.setItem(STORAGE.DATA_EMAIL, email)
    }
    await writeAccountStash(owner, await readAccountData(owner))
    localStorage.setItem(STORAGE.DATA_SWITCH, account)
  } catch (e) {
    startSession(owner) // it is still theirs
    throw e
  }
  await finishSwitch(account)
  return true
}

/**
 * The data of the person who has just signed in is in place. A server set up anew gives them another account: what
 * was put aside under the former one is theirs too, once the server says that it has never had such an account.
 * One that was deleted, on this device or another, takes what is kept of it along.
 */
export async function adoptFormerAccount(email: string): Promise<void> {
  if (!ownDataInPlace()) return
  // Empty: the account is to be deleted, and its data is not to come back
  if (localStorage.getItem(STORAGE.DATA_EMAIL) !== '') localStorage.setItem(STORAGE.DATA_EMAIL, email)
  const account = sessionAccount()
  for (const former of await stashedAccounts()) {
    if (former === account) continue
    const saved = await readAccountStash(former)
    // Its owner has asked to delete the account, whoever it is
    const isToGo = emailOf(saved) === ''
    if (!isToGo && emailOf(saved)?.toLowerCase() !== email.toLowerCase()) continue
    const { exists, deleted } = await api.accountExists(former)
    if (deleted) await deleteAccountStash(former)
    if (isToGo || exists || deleted) continue
    await alone(async () => {
      assertOwnData()
      await addAccountData(unsyncedAccountData(saved!))
      await deleteAccountStash(former)
    })
  }
}

const alone = <T>(work: () => Promise<T>) => exclusive('leerio-account', work)

/**
 * Make the device's data `account`'s ('' — a guest's). Returns true when someone else's data was
 * in place, so whatever the screens still hold in memory is not theirs.
 */
export const claimAccountData = (account: string): Promise<boolean> => alone(() => claim(account, false))

/** The same, by the server's answer to "who is signed in" */
export const confirmAccountData = (account: string): Promise<boolean> => alone(() => claim(account, true))

/** A change of hands the app was killed in the middle of. Returns true when the data was replaced. */
export async function finishInterruptedSwitch(): Promise<boolean> {
  return alone(async () => {
    const renumbered = await finishRenumbering()
    const unfinished = localStorage.getItem(STORAGE.DATA_SWITCH)
    if (unfinished !== null) await finishSwitch(unfinished)
    // Before anything is changed here: what was put aside would come back as it was then
    const owner = sessionAccount()
    if (owner && !replacedElsewhere()) {
      await bringBack(owner)
      await deleteAccountStash(owner)
    }
    return renumbered || unfinished !== null
  })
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
