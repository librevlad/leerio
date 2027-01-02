/** Where a listener stopped in a book, and which of two places stays: see server/places.py */
import type { Bookmark, PlaybackPosition, Spot, Track } from '../types'
import { chapterFileNames, isPartName, stripAudioExtension } from './audioFiles'
import { timeOf } from './serverTime'

/** Seconds: a place that was only opened, not listened to */
export const LISTENED = 30
/** Seconds of listening after which nobody wants the former place back */
const SETTLED = 3600

export const isUnsent = (place: PlaybackPosition) => place.sent === undefined || place.sent !== (place.updated ?? null)

/** The same number of another file is another chapter: one of the devices has fewer of them */
const isSameChapter = (a: Spot, b: Spot) =>
  a.track_index === b.track_index && (!a.filename || !b.filename || a.filename === b.filename)

export const isNear = (a: Spot, b: Spot) => isSameChapter(a, b) && Math.abs(a.position - b.position) < LISTENED

export const spotOf = ({ track_index, position, filename, updated }: Spot): Spot => ({
  track_index,
  position,
  filename,
  updated,
})

type File = Pick<Track, 'filename'> & Partial<Pick<Track, 'path'>>

/** Names of the files themselves: the listener may have given the chapters others */
export const ownNames = (tracks: File[]) => chapterFileNames(tracks.map(({ path, filename }) => path || filename))

/** `order[new] = old`: where each of the files was, -1 for one that was not there */
export function orderOf(before: File[], now: File[]): number[] {
  const names = ownNames(before)
  return ownNames(now).map((name) => names.indexOf(name))
}

/** Whether the file of the place is here, by its own name or by the one the listener gave it */
export function isFileHere({ filename }: Spot, tracks: File[]): boolean {
  return !filename || ownNames(tracks).includes(filename) || tracks.some((track) => track.filename === filename)
}

/** One list of names is asked about for each of its files: a folder of three hundred would hold the screen */
function perList<T>(count: (names: string[]) => T): (names: string[]) => T {
  const kept = new WeakMap<string[], { value: T }>()
  return (names) => {
    const known = kept.get(names) ?? { value: count(names) }
    kept.set(names, known)
    return known.value
  }
}

const plainName = (name: string) => stripAudioExtension(name).normalize('NFC').toLowerCase().trim()

/** A name without the number of a copy: "дорога (1)" */
const bareName = (name: string) => plainName(name).replace(/\s*\(\d+\)$/, '')

/** "Дорога (1)" may be a copy of "Дорога"; of "Дорога (2)" it is the one before */
const isCopy = (a: string, b: string) =>
  bareName(a) === bareName(b) && [a, b].some((name) => plainName(name) === bareName(name))

/** A later number is a year */
const LAST_NUMBER = 999

/** The number in brackets and the year count only when there is no other: "Кобзар (2)", but "05 (1)" and "05 (2019)" */
function numbersIn(name: string): number[] {
  const numbers = (bareName(name).match(/\d+/g) ?? plainName(name).match(/\d+/g) ?? []).map(Number)
  const chapters = numbers.filter((n) => n <= LAST_NUMBER)
  return chapters.length ? chapters : numbers
}

/** How the files are named: "05", "Chapter 5", "05 - Road", "CD 1 - 05" */
const styleOf = (name: string) =>
  [/^\d/.test(plainName(name)), /\p{L}/u.test(plainName(name)), numbersIn(name).length].join()

const stylesOf = perList((names) => names.map(styleOf))
const plainNames = perList((names) => names.map(plainName))

/** The numbers in the names without those that all of them begin or end with: of the book or of how many there are */
const ownNumbers = perList((names): number[][] => {
  const all = names.map(numbersIn)
  const shortest = Math.min(...all.map((numbers) => numbers.length))
  let start = 0
  while (start < shortest && all.every((numbers) => numbers[start] === all[0]![start])) start++
  const fromEnd = (numbers: number[], slot: number) => numbers[numbers.length - 1 - slot]
  let end = 0
  while (end < shortest - start && all.every((numbers) => fromEnd(numbers, end) === fromEnd(all[0]!, end))) end++
  return all.map((numbers) => numbers.slice(start, numbers.length - end))
})

function isAmong(few: number[], many: number[]): boolean {
  const left = [...many]
  return few.every((n) => left.includes(n) && left.splice(left.indexOf(n), 1))
}

/** The number that tells the files apart: of the chapter in "03 - 12 chairs", "Part 2 Chapter 3"; not in "CD 2 - 03" */
const chapterNumbers = perList((names): (number | undefined)[] => {
  const own = ownNumbers(names)
  const ends = [own.map((numbers) => numbers[0]), own.map((numbers) => numbers[numbers.length - 1])]
  const unique = ends.map((side) => {
    const count = new Map<number | undefined, number>()
    side.forEach((n) => count.set(n, (count.get(n) ?? 0) + 1))
    return side.map((n) => (count.get(n) === 1 ? n : undefined))
  })
  return own.map((_, i) => unique[0]![i] ?? unique[1]![i])
})

const startsWithNumber = (name: string) => /^\d/.test(plainName(name))

/** Files with the numbers of that name: "05" and "05 - Chapter 5", but not "01 - Prologue" and "02 - Chapter 1" */
function withNumberOf(filename: string, names: string[]): number[] {
  const style = styleOf(filename)
  const styles = stylesOf(names)
  const was = numbersIn(filename)
  if (!was.length) return []
  const numbered = startsWithNumber(filename)
  const chapters = chapterNumbers(names)
  return ownNumbers(names).flatMap((numbers, i) => {
    if (!numbers.length) return []
    if (numbers.length === was.length && styles[i] === style) {
      return numbers.join() === was.join() ? [i] : []
    }
    if (chapters[i] === (numbered ? was[0] : was[was.length - 1])) return [i]
    if (numbered && startsWithNumber(names[i]!) && numbers[0] !== was[0]) return []
    if (was.length === 1) return (chapters[i] ?? numbers[numbers.length - 1]) === was[0] ? [i] : []
    return isAmong(was, numbers) || isAmong(numbers, was) ? [i] : []
  })
}

/** None is missing from the first one on, as far as their numbers tell: only then does the order say which is which */
const isWhole = perList((names): boolean => {
  const chapters = chapterNumbers(names)
  const own = ownNumbers(names)
  const numbered = own.flatMap((numbers, i) => (numbers.length ? [i] : []))
  return numbered.every((i, order) => {
    const numbers = own[i]!
    const before = own[numbered[order - 1] ?? -1] ?? []
    const isNext = (slot: number) => numbers[slot]! <= 1 || numbers[slot] === (before[slot] ?? 0) + 1
    const changed = numbers.findIndex((n, slot) => n !== before[slot])
    const isOfDisc = chapters[i] === undefined && numbers.length > 1
    return changed >= 0 && isNext(changed) && (changed > 0 || !isOfDisc || isNext(1))
  })
})

const wordsIn = (name: string) =>
  plainName(name)
    .match(/\p{L}+/gu)
    ?.join(' ')

/** "Дорога" of "02 - Дорога" and "Глава 3. Дорога": a chapter keeps it when it gets another number */
function titleIn(name: string): string | undefined {
  const title = plainName(name)
    // The first one only, and no year: "07 - 1941 год" is not "08 - 1942 год"
    .replace(/(?<!\d)\d{1,3}(?!\d)(?=.*\p{L})/u, '')
    .replace(/[\s\-–—_.,:;#№]+/g, ' ')
    .trim()
  return /\p{L}/u.test(title) && !isPartName(title) ? title : undefined
}

const titlesOf = perList((names) => names.map(titleIn))

/** Where a value stands when it is there once */
function onlyAt<T>(list: T[], value: T): number | undefined {
  const at = list.indexOf(value)
  return at >= 0 && list.indexOf(value, at + 1) < 0 ? at : undefined
}

/** "03 - Chapter 3" in place of "02 - Chapter 2": the same names, another chapter */
function isNextOne(filename: string, name: string): boolean {
  const pattern = (text: string) => plainName(text).replace(/\d+/g, '#')
  const numbers = (text: string) => plainName(text).match(/\d+/g)?.map(Number).join()
  return pattern(filename) === pattern(name) && numbers(filename) !== numbers(name)
}

/** The only file here may be the whole book under another name, or a chapter of it with a number of its own */
function isOnlyOne(filename: string, name: string): boolean {
  const [was, now] = [filename, name].map(numbersIn) as [number[], number[]]
  const [last = 0] = now.slice(-1)
  if (!last || last > LAST_NUMBER || (wordsIn(filename) ?? '') === wordsIn(name)) return true
  if ([filename, name].every(startsWithNumber) && was[0] !== now[0]) return false
  return was.length && was[0]! <= LAST_NUMBER ? was[was.length - 1] === last : last === 1
}

/**
 * Which of the files is the one of the place under another name: "05.mp3" and "Chapter 5.mp3". `byOrder`: the one that
 * stands there will do when the name tells nothing
 */
function renamedTo(filename: string, names: string[], index: number, byOrder: boolean): number | undefined {
  const name = names[index]
  if (name !== undefined && isNextOne(filename, name)) return undefined
  if (names.length === 1) return byOrder && index === 0 && isOnlyOne(filename, name!) ? 0 : undefined
  const was = numbersIn(filename)
  const sameNumber = withNumberOf(filename, names)
  const isNumberSure = sameNumber.length === 1 && chapterNumbers(names)[sameNumber[0]!] !== undefined
  if (sameNumber.includes(index) && (isNumberSure || isWhole(names))) return index
  const words = wordsIn(filename)
  const hasSameWords = name !== undefined && !!words && words === wordsIn(name)
  const isOnlyWith = (text?: string) => names.filter((other) => wordsIn(other) === text).length === 1
  if (!was.length) return hasSameWords && isOnlyWith(words) ? index : undefined
  // The files were given names of another kind: the numbers are left, then the order
  if (!hasSameWords && stylesOf(names).includes(styleOf(filename))) return undefined
  const isOfCopy = hasSameWords && !/\d/.test(bareName(filename))
  if (was.length === 1 && sameNumber.length && !isOfCopy) {
    const isSure = sameNumber.length === 1 && chapterNumbers(names)[sameNumber[0]!] === was[0]
    return isSure ? sameNumber[0] : undefined
  }
  if (!byOrder || name === undefined) return undefined
  return names.some((other) => numbersIn(other).length) && isWhole(names) ? index : undefined
}

/** The same file under a new name that stands elsewhere in the order */
function isMovedName(filename: string, names: string[], to: number, sameNumber: number[]): boolean {
  const name = names[to]!
  if (isNextOne(filename, name)) return false
  if (sameNumber.includes(to)) return true
  const words = wordsIn(filename)
  return !!words && words === wordsIn(name) && !(numbersIn(filename).length && numbersIn(name).length)
}

/** Its chapter among the files here, in whatever order. undefined: its file is not here, and no other stands for it */
export function chapterHere(spot: Spot, tracks: File[], names = ownNames(tracks), byOrder = true): number | undefined {
  if (!tracks.length) return undefined
  return sameFile(spot, tracks, names) ?? sameTitle(spot, names) ?? chapterRenamed(spot, names, byOrder)
}

/** By its name, whatever copying and converting have done to it */
function sameFile({ filename, track_index }: Spot, tracks: File[], ownNames: string[]): number | undefined {
  if (filename) {
    for (const names of [ownNames, tracks.map((track) => track.filename)]) {
      if (names[track_index] === filename) return track_index
      const found = names.indexOf(filename)
      if (found >= 0) return found
    }
    const plain = plainName(filename)
    const same = plainNames(ownNames).flatMap((name, i) => (name === plain ? [i] : []))
    if (same.includes(track_index)) return track_index
    const found = same.length ? same : ownNames.flatMap((name, i) => (isCopy(filename, name) ? [i] : []))
    if (found.length === 1) return found[0]
  }
  return undefined
}

function sameTitle({ filename }: Spot, names: string[]): number | undefined {
  const title = filename && titleIn(filename)
  const titles = titlesOf(names)
  // One title for all is that of the book. Two chapters may have one title: it moved only if its number has gone to another
  const isMoved = title && new Set(titles).size > 1 && withNumberOf(filename, names).length > 0
  return isMoved ? onlyAt(titles, title) : undefined
}

function chapterRenamed({ filename, track_index }: Spot, names: string[], byOrder = true): number | undefined {
  if (filename) return renamedTo(filename, names, track_index, byOrder)
  return track_index < names.length ? track_index : undefined
}

type Mark = Pick<Bookmark, 'track' | 'filename'>

/** By the names, which are the same on every device; by the numbers where one of them has none */
export const isSameChapterOf = (a: Mark, b: Mark) =>
  a.filename && b.filename ? a.filename === b.filename : a.track === b.track

const spotOfMark = ({ track, filename }: Mark): Spot => ({
  track_index: track,
  position: 0,
  filename: filename ?? undefined,
})

/** In place of a file that is not here the order would give another chapter; but the only file may be the whole book */
const chapterOfMark = (mark: Mark, tracks: File[], names: string[]) =>
  chapterHere(spotOfMark(mark), tracks, names, tracks.length === 1)

/** Which of the chapters here each bookmark is in. undefined: its file is not here */
export function marksIn(tracks: File[]): (mark: Mark) => number | undefined {
  const names = ownNames(tracks)
  // Every line of the list asks several times, and a file that is not here is looked for among all of them
  const found = new Map<string, number | undefined>()
  return (mark) => {
    // Of an earlier version, or the chapters are still on their way: the number is all there is
    if (!mark.filename || !tracks.length) return mark.track
    const key = `${mark.track}/${mark.filename}`
    if (!found.has(key)) found.set(key, chapterOfMark(mark, tracks, names))
    return found.get(key)
  }
}

/**
 * The bookmarks once the chapters are others: `order[new] = old`. The same one while its name tells the chapter: what
 * it is called here is no news for other devices. undefined: its chapter is gone; in a folder the bookmark waits for
 * the file, unless another one would be taken for it.
 */
export function marksAfter(order: number[], files: string[], before: string[], isFolder: boolean) {
  const [now, were] = [files, before].map((names) => names.map((filename) => ({ filename }))) as [File[], File[]]
  return <T extends Mark>(mark: T): T | undefined => {
    // What is only likely is not to be written over the name other devices know it by
    const from = chapterHere(spotOfMark(mark), were, before, false)
    if (from === undefined) return mark
    const to = order.indexOf(from)
    if (!mark.filename && to === mark.track) return mark
    const named = mark.filename ? mark : { ...mark, filename: before[from] }
    if (to < 0) return isFolder && chapterOfMark(named, now, files) === undefined ? named : undefined
    return chapterHere(spotOfMark(named), now, files, false) === to
      ? named
      : { ...mark, track: to, filename: files[to] }
  }
}

type SizedFile = File & { size?: number }

/** A file known by its path, unless by its size it is the one of another path: files may have been given each other's names */
function samePath(before: SizedFile[], now: SizedFile[]): number[] {
  const order = now.map(({ path, size }) =>
    before.findIndex((known) => known.path === path && (known.size ?? size) === size),
  )
  const sizes = before.map(({ size }, from) => (order.includes(from) ? undefined : size))
  const sizesNow = now.map(({ size }, to) => (order[to] === -1 ? size : undefined))
  sizesNow.forEach((size, to) => {
    if (size && onlyAt(sizesNow, size) !== undefined) order[to] = onlyAt(sizes, size) ?? -1
  })
  return order.map((from, to) => {
    const named = from === -1 ? before.findIndex(({ path }) => path === now[to]!.path) : from
    return from === -1 && order.includes(named) ? -1 : named
  })
}

/**
 * `order[new] = old` for a folder that has changed: a file known by its path, or the one that stands for it
 * under another name; -1 for a new one.
 */
export function folderOrder(before: SizedFile[], now: SizedFile[]): number[] {
  const order = samePath(before, now)
  const names = ownNames(before)
  const namesNow = ownNames(now)
  const link = (find: (index: number) => number | undefined) =>
    before.forEach((_, index) => {
      if (order.includes(index)) return
      const to = find(index)
      if (to !== undefined && order[to] === -1) order[to] = index
    })
  // The titles of all first: the number of one may have gone to another
  const titles = names.map(titleIn)
  const titlesNow = namesNow.map(titleIn)
  link((index) => {
    const title = titles[index]
    return title && onlyAt(titles, title) !== undefined ? onlyAt(titlesNow, title) : undefined
  })
  link((index) => {
    const spot = { track_index: index, position: 0, filename: names[index] }
    return sameFile(spot, now, namesNow) ?? chapterRenamed(spot, namesNow)
  })
  // A new name may have another place in the order
  const free = order.flatMap((from, to) => (from === -1 ? [to] : []))
  before.forEach((_, index) => {
    if (order.includes(index)) return
    const sameNumber = withNumberOf(names[index]!, namesNow)
    const same = free.filter((to) => order[to] === -1 && isMovedName(names[index]!, namesNow, to, sameNumber))
    if (same.length === 1) order[same[0]!] = index
  })
  // Titles in place of numbers tell nothing: the files stand as they stood
  const isNumbered = (name: string) => numbersIn(name).length > 0
  const isTitled = before.length === now.length && names.every(isNumbered) && !namesNow.some(isNumbered)
  return isTitled && order.every((from) => from === -1) ? order.map((_, index) => index) : order
}

/** The next place in a book, `seconds` of listening after `previous`; undefined: nobody counted */
export function goOn(
  previous: PlaybackPosition | undefined,
  spot: Spot,
  seconds: number | undefined,
): PlaybackPosition {
  // Of an earlier version that did not count: it was listened to
  const before = previous && isUnsent(previous) ? previous.heard : 0
  const former = previous?.former
  return {
    ...spotOf(spot),
    by: previous?.by ?? crypto.randomUUID(),
    seen: previous?.seen,
    sent: previous?.sent,
    editionSeen: previous?.editionSeen,
    heard: before === undefined || seconds === undefined ? undefined : before + seconds,
    former: former && { ...former, heard: (former.heard ?? 0) + (seconds ?? 0) },
  }
}

/** Seconds listened between two places when nobody counted them */
export function heardBetween(previous: PlaybackPosition | undefined, spot: Spot): number | undefined {
  if (!previous || !isNear(previous, spot)) return undefined
  return Math.max(0, spot.position - previous.position)
}

/** The place is not among the files here: listening starts anew beside it */
export const apartFrom = (place: PlaybackPosition): PlaybackPosition => ({
  track_index: 0,
  position: 0,
  updated: new Date().toISOString(),
  by: crypto.randomUUID(),
  heard: 0,
  former: spotOf(place),
})

/** In a file it is a place of no device, and nobody has sent it */
export function portablePlace(place: PlaybackPosition): PlaybackPosition {
  const { track_index, position, filename, updated, finished, former } = place
  return { track_index, position, filename, updated, finished, former: former ? spotOf(former) : undefined }
}

/** The server has taken the place that was sent, and it may have gone on since */
export function taken(here: PlaybackPosition, sent: PlaybackPosition, answer: PlaybackPosition): PlaybackPosition {
  const { former } = answer
  return {
    ...here,
    seen: answer.updated,
    sent: sent.updated ?? null,
    heard: here.heard === undefined ? 0 : Math.max(0, here.heard - (sent.heard ?? 0)),
    former: former
      ? { ...former, heard: here.former && isNear(here.former, former) ? here.former.heard : 0 }
      : undefined,
  }
}

/** The place of another device, as it is kept here */
export function adopted(answer: PlaybackPosition, here?: PlaybackPosition): PlaybackPosition {
  const ahead = answer.now ? Date.now() - timeOf(answer.now) : 0
  const updated = new Date(Math.max(0, timeOf(answer.updated) + ahead)).toISOString()
  return {
    ...spotOf(answer),
    updated,
    seen: answer.updated,
    sent: updated,
    heard: 0,
    former: answer.former ?? undefined,
    ...(here?.finished && isNear(here, answer) && { finished: true }),
  }
}

/** Where listening was before another device or a new start took over */
export function formerSpot({ former, ...place }: PlaybackPosition): Spot | undefined {
  return former && (former.heard ?? 0) < SETTLED && !isNear(former, place) ? former : undefined
}
