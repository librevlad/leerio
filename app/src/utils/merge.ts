/**
 * One record on two sides, this device and the server.
 *
 * `base` is what both had when they last agreed; without it they have never met: a guest wrote it, or it is
 * the first sync. What only one side changed is taken from there. When both did, nothing written is lost:
 * texts are put together, lists get the additions and the removals of both, a change outlives a deletion.
 * Of two single values (a rating, a status, a name) one has to give way: the older one, and a guest's to the account's.
 */
export interface Versions<T> {
  base?: T
  mine?: T
  theirs?: T
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function merge<T>({ base, mine, theirs }: Versions<T>, both: (mine: T, theirs: T) => T): T | undefined {
  if (same(mine, theirs) || same(mine, base)) return theirs
  if (same(theirs, base)) return mine
  if (mine === undefined || theirs === undefined) return mine ?? theirs
  return both(mine, theirs)
}

export const mergeValue = <T>(versions: Versions<T>, mineIsNewer: boolean): T | undefined =>
  merge(versions, (mine, theirs) => (mineIsNewer && versions.base !== undefined ? mine : theirs))

/** An empty text is no text */
export function mergeText({ base, mine, theirs }: Versions<string>): string | undefined {
  const versions = { base: base || undefined, mine: mine || undefined, theirs: theirs || undefined }
  return merge(versions, (a, b) => {
    if (b.includes(a)) return b
    return a.includes(b) ? a : `${b}\n\n${a}`
  })
}

export function mergeList({ base = [], mine = [], theirs = [] }: Versions<string[]>): string[] {
  const merged = merge({ base, mine, theirs }, () => {
    const kept = (x: string) => !base.includes(x) || (mine.includes(x) && theirs.includes(x))
    return [...new Set([...mine, ...theirs])].filter(kept)
  })
  return merged ?? []
}
