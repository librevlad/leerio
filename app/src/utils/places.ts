/** Where a listener stopped in a book, and which of two places stays: see server/places.py */
import type { PlaybackPosition, Spot, Track } from '../types'
import { timeOf } from './serverTime'

/** Seconds: a place that was only opened, not listened to */
const LISTENED = 30
/** Seconds of listening after which nobody wants the former place back */
const SETTLED = 3600

export const isUnsent = (place: PlaybackPosition) => place.sent === undefined || place.sent !== (place.updated ?? null)

export const isNear = (a: Spot, b: Spot) =>
  a.track_index === b.track_index && Math.abs(a.position - b.position) < LISTENED

export const spotOf = ({ track_index, position, filename, updated }: Spot): Spot => ({
  track_index,
  position,
  filename,
  updated,
})

/** Its chapter among the files here: there may be fewer of them, or in another order. undefined: it is not here */
export function chapterHere(spot: Spot, tracks: Pick<Track, 'filename'>[]): number | undefined {
  if (spot.filename && tracks[spot.track_index]?.filename !== spot.filename) {
    const found = tracks.findIndex(({ filename }) => filename === spot.filename)
    return found < 0 ? undefined : found
  }
  return spot.track_index < tracks.length ? spot.track_index : undefined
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
