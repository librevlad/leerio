/** Where a listener stopped in a book, and which of two places stays: see server/places.py */
import type { PlaybackPosition, Spot, Track } from '../types'
import { chapterFileNames, stripAudioExtension } from './audioFiles'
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

/**
 * Whether the file of that number is the one of the place under another name: "05.mp3" and "Chapter 5.mp3".
 * `isMoved`: the number says nothing, only the names do
 */
function isRenamed(filename: string, names: string[], index: number, isMoved = false): boolean {
  const was = plainName(filename)
  const now = plainName(names[index]!)
  if (was === now) return true
  const [before, after] = [numbersIn(was), numbersIn(now)]
  const pattern = (name: string) => name.replace(/\d+/g, '#')
  // "03 - Chapter 3" in place of "02 - Chapter 2": the same names, another chapter
  if (pattern(was) === pattern(now)) return before.join() === after.join()
  const words = (name: string) => name.match(/\p{L}+/gu)?.join(' ')
  if (names.length === 1 || (words(was) && words(was) === words(now))) return true
  if (!before.length) return false
  // All the files were given names of another kind: their order is what is left
  if (!isMoved && !names.some((name) => styleOf(name) === styleOf(filename))) return true
  // A number in every name is the one of the book or the year
  const all = names.map(numbersIn)
  return after.some((n) => before.includes(n) && !all.every((numbers) => numbers.includes(n)))
}

/** Its chapter among the files here, in whatever order. undefined: its file is not here, and no other stands for it */
export function chapterHere(spot: Spot, tracks: File[]): number | undefined {
  const { filename, track_index } = spot
  if (filename) {
    for (const names of [ownNames(tracks), tracks.map((track) => track.filename)]) {
      if (names[track_index] === filename) return track_index
      const found = names.indexOf(filename)
      if (found >= 0) return found
    }
    const plain = ownNames(tracks).map(plainName)
    const same = plain.indexOf(plainName(filename))
    if (same >= 0 && plain.indexOf(plain[same]!, same + 1) < 0) return same
  }
  if (track_index >= tracks.length) return undefined
  return !filename || isRenamed(filename, ownNames(tracks), track_index) ? track_index : undefined
}

/**
 * `order[new] = old` for a folder that has changed: a file known by its path, or the one that stands for it
 * under another name; -1 for a new one.
 */
export function folderOrder(before: File[], now: File[]): number[] {
  const order = now.map((file) => before.findIndex((known) => known.path === file.path))
  const names = ownNames(before)
  before.forEach((_, index) => {
    if (order.includes(index)) return
    const to = chapterHere({ track_index: index, position: 0, filename: names[index] }, now)
    if (to !== undefined && order[to] === -1) order[to] = index
  })
  // A new name may have another place in the order
  const namesNow = ownNames(now)
  const free = order.flatMap((from, to) => (from === -1 ? [to] : []))
  before.forEach((_, index) => {
    if (order.includes(index)) return
    const same = free.filter((to) => order[to] === -1 && isRenamed(names[index]!, namesNow, to, true))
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
