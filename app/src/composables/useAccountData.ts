/**
 * What a person did with the server's books on this device (place, progress, statuses, bookmarks,
 * notes, quotes, collections) belongs to that person. When someone else signs in, or the person
 * signs out, it is put aside whole and comes back with their next sign-in, unsent changes included.
 *
 * Books kept on the device itself, and everything about them, stay with the device.
 */
import { STORAGE } from '../constants/storage'
import {
  addAccountData,
  clearAccountData,
  deleteAccountStash,
  readAccountData,
  readAccountStash,
  writeAccountStash,
} from './useLocalData'

const beforeSwitch: (() => void)[] = []

/** Runs while the leaving person's data is still in place: stop what keeps writing it. */
export function onAccountLeaving(callback: () => void) {
  beforeSwitch.push(callback)
}

/** '' — a guest's; absent — an install from before owners were recorded */
function dataOwner(): string {
  const owner = localStorage.getItem(STORAGE.DATA_OWNER)
  if (owner !== null) return owner
  try {
    return (JSON.parse(localStorage.getItem(STORAGE.USER) || 'null') as { user_id?: string } | null)?.user_id ?? ''
  } catch {
    return ''
  }
}

// A session may end by itself (401) before the first claim: remember whose data this is right away
if (localStorage.getItem(STORAGE.DATA_OWNER) === null && dataOwner()) {
  localStorage.setItem(STORAGE.DATA_OWNER, dataOwner())
}

async function finishSwitch(to: string) {
  await clearAccountData()
  if (to) await addAccountData((await readAccountStash(to)) ?? {})
  localStorage.setItem(STORAGE.DATA_OWNER, to)
  localStorage.removeItem(STORAGE.DATA_SWITCH)
  if (to) await deleteAccountStash(to)
}

let running: Promise<unknown> = Promise.resolve()

/**
 * Make the device's data `account`'s ('' — a guest's). Returns true when someone else's data was
 * in place, so whatever the screens still hold in memory is not theirs.
 */
export function claimAccountData(account: string): Promise<boolean> {
  const result = running.then(async () => {
    // Killed half-way last time: the leaving person's data is already saved, finish from there
    const unfinished = localStorage.getItem(STORAGE.DATA_SWITCH)
    if (unfinished !== null) await finishSwitch(unfinished)

    const owner = dataOwner()
    if (owner === account) {
      localStorage.setItem(STORAGE.DATA_OWNER, account)
      return unfinished !== null
    }
    if (!owner) {
      // What a guest did becomes theirs, next to what they left here before
      localStorage.setItem(STORAGE.DATA_OWNER, account)
      try {
        await addAccountData((await readAccountStash(account)) ?? {})
        await deleteAccountStash(account)
      } catch (e) {
        console.warn('[account] saved data not restored:', e) // the stash is intact
      }
      return false
    }
    for (const callback of beforeSwitch) callback()
    await writeAccountStash(owner, await readAccountData())
    localStorage.setItem(STORAGE.DATA_SWITCH, account)
    await finishSwitch(account)
    return true
  })
  running = result.catch(() => {})
  return result
}
