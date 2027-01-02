/** Where a listener stopped in a book, and which of two places stays: see server/places.py */
import type { PlaybackPosition, Spot, Track } from '../types'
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

const numbersIn = (name: string) => (stripAudioExtension(name).match(/\d+/g) ?? []).map(Number)

/** A name without what copying and converting change in it: "Дорога (1).MP3" and "дорога.m4a" */
const plainName = (name: string) =>
  stripAudioExtension(name)
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s*\(\d+\)$/, '')
    .trim()

/** How the files are named: "05", "Chapter 5", "05 - Road" */
const styleOf = (name: string) =>
  [/^\d/, /\d/, /\p{L}/u].map((part) => part.test(stripAudioExtension(name).trim())).join()

/** The numbers in the names, except those that all of them have: they are of the book or the year */
function ownNumbers(names: string[]): number[][] {
  const all = names.map((name) => numbersIn(plainName(name)))
  return all.map((numbers) => numbers.filter((n) => !all.every((others) => others.includes(n))))
}

/** Files with a number of that name */
function withNumberOf(filename: string, names: string[]): number[] {
  const was = numbersIn(plainName(filename))
  return ownNumbers(names).flatMap((numbers, i) => (numbers.some((n) => was.includes(n)) ? [i] : []))
}

const wordsIn = (name: string) =>
  plainName(name)
    .match(/\p{L}+/gu)
    ?.join(' ')

/** "Дорога" of "02 - Дорога" and "Глава 3. Дорога": a chapter keeps it when it gets another number */
function titleIn(name: string): string | undefined {
  const title = plainName(name)
    .replace(/\d+(?=.*\p{L})/gu, '')
    .replace(/[\s\-–—_.,:;#№]+/g, ' ')
    .trim()
  return /\p{L}/u.test(title) && !isPartName(title) ? title : undefined
}

/** Where a value stands when it is there once */
function onlyAt<T>(list: T[], value: T): number | undefined {
  const at = list.indexOf(value)
  return at >= 0 && list.indexOf(value, at + 1) < 0 ? at : undefined
}

/** "03 - Chapter 3" in place of "02 - Chapter 2": the same names, another chapter */
function isNextOne(filename: string, name: string): boolean {
  const pattern = (text: string) => plainName(text).replace(/\d+/g, '#')
  return (
    pattern(filename) === pattern(name) && numbersIn(plainName(filename)).join() !== numbersIn(plainName(name)).join()
  )
}

/** Which of the files is the one of the place under another name: "05.mp3" and "Chapter 5.mp3" */
function renamedTo(filename: string, names: string[], index: number): number | undefined {
  const name = names[index]
  if (name !== undefined && plainName(name) === plainName(filename)) return index
  if (name !== undefined && isNextOne(filename, name)) return undefined
  if (names.length === 1) return index === 0 ? 0 : undefined
  const was = numbersIn(plainName(filename))
  const sameNumber = withNumberOf(filename, names)
  if (sameNumber.includes(index)) return index
  const words = wordsIn(filename)
  const hasSameWords = name !== undefined && !!words && words === wordsIn(name)
  if (!was.length) return hasSameWords ? index : undefined
  // The files were given names of another kind: the numbers are left, then the order
  if (!hasSameWords && names.some((other) => styleOf(other) === styleOf(filename))) return undefined
  if (was.length === 1 && sameNumber.length) return sameNumber.length === 1 ? sameNumber[0] : undefined
  if (name === undefined) return undefined
  // Their numbers start later than the first: the chapters before are not here, and the order says nothing
  const isNumbered = was.includes(index + 1)
  const numbers = ownNumbers(names).flat()
  return isNumbered && numbers.length && Math.min(...numbers) > 1 ? undefined : index
}

/** The same file under a new name that stands elsewhere in the order */
function isMovedName(filename: string, names: string[], to: number): boolean {
  const name = names[to]!
  if (isNextOne(filename, name)) return false
  if (withNumberOf(filename, names).includes(to)) return true
  const words = wordsIn(filename)
  return !!words && words === wordsIn(name) && !(numbersIn(filename).length && numbersIn(name).length)
}

/** Its chapter among the files here, in whatever order. undefined: its file is not here, and no other stands for it */
export function chapterHere(spot: Spot, tracks: File[]): number | undefined {
  return sameFile(spot, tracks) ?? sameTitle(spot, tracks) ?? chapterRenamed(spot, tracks)
}

/** By its name, whatever copying and converting have done to it */
function sameFile({ filename, track_index }: Spot, tracks: File[]): number | undefined {
  if (filename) {
    for (const names of [ownNames(tracks), tracks.map((track) => track.filename)]) {
      if (names[track_index] === filename) return track_index
      const found = names.indexOf(filename)
      if (found >= 0) return found
    }
    return onlyAt(ownNames(tracks).map(plainName), plainName(filename))
  }
  return undefined
}

function sameTitle({ filename }: Spot, tracks: File[]): number | undefined {
  const title = filename && titleIn(filename)
  const titles = ownNames(tracks).map(titleIn)
  // One title for all is that of the book
  return title && new Set(titles).size > 1 ? onlyAt(titles, title) : undefined
}

function chapterRenamed({ filename, track_index }: Spot, tracks: File[]): number | undefined {
  if (filename) return renamedTo(filename, ownNames(tracks), track_index)
  return track_index < tracks.length ? track_index : undefined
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
    return sameFile(spot, now) ?? chapterRenamed(spot, now)
  })
  // A new name may have another place in the order
  const free = order.flatMap((from, to) => (from === -1 ? [to] : []))
  before.forEach((_, index) => {
    if (order.includes(index)) return
    const same = free.filter((to) => order[to] === -1 && isMovedName(names[index]!, namesNow, to))
    if (same.length === 1) order[same[0]!] = index
  })
  return order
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
