/**
 * One record on two sides, this device and the server.
 *
 * `base` is what both had when they last agreed; without it they have never met: a guest wrote it, or it is
 * the first sync. What only one side changed is taken from there. When both did, nothing written is lost:
 * texts are put together, lists get the additions and the removals of both, a change outlives a deletion.
 * Of two single values (a rating, a status, a name) the older one has to give way.
 */
export interface Versions<T> {
  base?: T
  mine?: T
  theirs?: T
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function merge<T>({ base, mine, theirs }: Versions<T>, both: (mine: T, theirs: T) => T): T | undefined {
  if (same(mine, theirs) || same(mine, base)) return theirs
  if (same(theirs, base)) return mine
  if (mine === undefined || theirs === undefined) return mine ?? theirs
  return both(mine, theirs)
}

export const mergeValue = <T>(versions: Versions<T>, mineIsNewer: boolean): T | undefined =>
  merge(versions, (mine, theirs) => (mineIsNewer ? mine : theirs))

/** The further one, where both sides went on listening */
export const mergeProgress = (versions: Versions<number>) => merge(versions, Math.max)

export function mergeList({ base = [], mine = [], theirs = [] }: Versions<string[]>): string[] {
  const merged = merge({ base, mine, theirs }, () => {
    const kept = (x: string) => !base.includes(x) || (mine.includes(x) && theirs.includes(x))
    return [...new Set([...mine, ...theirs])].filter(kept)
  })
  return merged ?? []
}

// ── Texts ────────────────────────────────────────────────────────

const lines = (text: string) => text.split('\n')
const words = (text: string) => text.split(/(\s+)/).filter(Boolean)

/** Longer texts than this are not compared piece by piece: 16 MB for the table */
const MAX_TABLE = 8_000_000

/** For each piece of `a` the place of the same piece in `b`, -1 where there is none: the longest common order */
function common(a: string[], b: string[]): number[] {
  const found = new Array<number>(a.length).fill(-1)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) found[start] = start++
  let [endA, endB] = [a.length, b.length]
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) found[--endA] = --endB
  const [n, m] = [endA - start, endB - start]
  if (n * m > MAX_TABLE) return found

  const width = m + 1
  const length = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      length[i * width + j] =
        a[start + i] === b[start + j]
          ? length[(i + 1) * width + j + 1]! + 1
          : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!)
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[start + i] === b[start + j]) found[start + i++] = start + j++
    else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i++
    else j++
  }
  return found
}

type Pieces = string[]
/** Puts together a part that both sides changed */
type Resolve = (base: Pieces, mine: Pieces, theirs: Pieces) => Pieces

const placeOf = (part: Pieces, whole: Pieces) =>
  whole.findIndex((_, i) => part.every((piece, k) => whole[i + k] === piece))

/** `part` with something added before and after it */
function around(part: Pieces, whole: Pieces): [Pieces, Pieces] | undefined {
  const at = placeOf(part, whole)
  return at < 0 ? undefined : [whole.slice(0, at), whole.slice(at + part.length)]
}

function mergePieces(base: Pieces, mine: Pieces, theirs: Pieces, resolve: Resolve): Pieces {
  const inMine = common(base, mine)
  const inTheirs = common(base, theirs)
  const merged: Pieces = []
  let [b, m, t] = [0, 0, 0]
  for (let i = 0; i <= base.length; i++) {
    const end = i === base.length
    if (!end && (inMine[i]! < 0 || inTheirs[i]! < 0)) continue
    const part = base.slice(b, i)
    const my = mine.slice(m, end ? undefined : inMine[i])
    const their = theirs.slice(t, end ? undefined : inTheirs[i])
    merged.push(...mergePart(part, my, their, resolve))
    if (!end) merged.push(base[i]!)
    ;[b, m, t] = [i + 1, inMine[i]! + 1, inTheirs[i]! + 1]
  }
  return merged
}

function mergePart(base: Pieces, mine: Pieces, theirs: Pieces, resolve: Resolve): Pieces {
  if (same(mine, theirs) || same(mine, base)) return theirs
  if (same(theirs, base)) return mine
  if (base.length) {
    const added = around(base, mine)
    if (added) return [...added[0], ...theirs, ...added[1]]
    const addedThere = around(base, theirs)
    if (addedThere) return [...addedThere[0], ...mine, ...addedThere[1]]
  }
  return resolve(base, mine, theirs)
}

/** One inside the other, whole pieces of it, is the longer one */
function inside(mine: Pieces, theirs: Pieces): Pieces | undefined {
  if (placeOf(mine, theirs) >= 0) return theirs
  return placeOf(theirs, mine) >= 0 ? mine : undefined
}

class Conflict extends Error {}

/** Within a line: only what does not touch the same words; two endings of texts that have never `met` stay apart */
function mergeWords(base: string, mine: string, theirs: string, met: boolean): string | undefined {
  try {
    const merged = mergePieces(words(base), words(mine), words(theirs), (part, my, their) => {
      const whole = !part.length && inside(my, their)
      if (whole) return whole
      if (part.length || !met) throw new Conflict()
      const apart = /\S$/.test(their.join('')) && /^\S/.test(my.join('')) ? [' '] : []
      return [...their, ...apart, ...my]
    })
    return merged.join('')
  } catch (e) {
    if (e instanceof Conflict) return undefined
    throw e
  }
}

/** What both have in the same order, if that is most of the shorter one */
function sharedWords(a: string, b: string): string | undefined {
  const [my, their] = [words(a), words(b)]
  const inTheirs = common(my, their)
  const isWord = (piece: string) => piece.trim() !== ''
  const shared = my.filter((_, i) => inTheirs[i]! >= 0)
  const shorter = Math.min(my.filter(isWord).length, their.filter(isWord).length)
  return shared.filter(isWord).length * 2 > shorter ? shared.join('') : undefined
}

function mergeLines(base: Pieces, mine: Pieces, theirs: Pieces): Pieces {
  const met = base.length > 0
  return mergePieces(base, mine, theirs, (part, my, their) => {
    if (!my.length || !their.length) return [...their, ...my]
    const [a, b] = [my.join('\n'), their.join('\n')]
    const added = met && !part.length
    const whole = added ? inside(my, their) : inside(words(a), words(b))?.join('').split('\n')
    if (whole) return whole
    // Never met, but mostly the same words: two versions of one text
    const shared = part.length ? part.join('\n') : met ? undefined : sharedWords(a, b)
    if (shared !== undefined) {
      const merged = mergeWords(shared, a, b, met)
      if (merged !== undefined) return lines(merged)
    }
    const apart = part.length || !met ? [''] : []
    return [...their, ...apart, ...my]
  })
}

/** An empty text is no text */
export function mergeText({ base, mine, theirs }: Versions<string>): string | undefined {
  const versions = { base: base || undefined, mine: mine || undefined, theirs: theirs || undefined }
  return merge(versions, (a, b) => {
    const [my, their] = [lines(a), lines(b)]
    // Never met, they may still share a part: it is not repeated
    const shared = () => {
      const inTheirs = common(my, their)
      const kept = my.filter((_, i) => inTheirs[i]! >= 0)
      return kept.some((line) => line.trim()) ? kept : []
    }
    return mergeLines(base ? lines(base) : shared(), my, their).join('\n')
  })
}
