import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { STORAGE } from '../constants/storage'
import type { FsBookMeta } from '../types'
import { bookRate } from './listeningPreferences'
import { chapterHere } from './places'

export interface NativePlaybackState {
  bookId: string
  trackIndex: number
  trackCount: number
  seconds: number
  duration: number
  playing: boolean
  requestedPlay: boolean
  loading: boolean
  error: boolean
  speed: number
  sleep: number | null
}

export interface NativePlace {
  track?: number
  ms?: number
  updated?: number
}

interface NativePlaybackPlugin {
  configure(options: { enabled: boolean; external: boolean }): Promise<void>
  publish(options: { books: Record<string, unknown> }): Promise<void>
  state(): Promise<NativePlaybackState>
  saved(options: { bookId: string }): Promise<NativePlace>
  /** Its place and speed; without a book, of all of them */
  forget(options: { bookId?: string }): Promise<void>
  loadBook(options: {
    bookId: string
    trackIndex: number
    seconds: number
    speed: number
    volume: number
    play: boolean
  }): Promise<void>
  command(options: { action: string; value?: number; track?: number }): Promise<void>
  addListener(event: 'state', listener: (state: NativePlaybackState) => void): Promise<PluginListenerHandle>
}

export const nativePlayback = registerPlugin<NativePlaybackPlugin>('NativePlayback')

export function nativeAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable?.('NativePlayback') === true
}

export function nativeEnabled(): boolean {
  return nativeAvailable() && localStorage.getItem(STORAGE.NATIVE_PLAYBACK) === 'true'
}

export function nativeCatalog(
  books: FsBookMeta[],
  chapterTitle: (filename: string, index: number) => string,
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const book of books) {
    if (!book.id.startsWith('fs:') || !book.tracks.length) continue
    let position: { track: number; ms: number; updated: number } | undefined
    /** When its place was saved, while the chapter of it is not here: the car does not start another one by itself */
    let missing: number | undefined
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE.POSITION_PREFIX + book.id) || 'null')
      const track = raw ? chapterHere(raw, book.tracks) : undefined
      if (
        raw &&
        Number.isInteger(raw.track_index) &&
        raw.track_index >= 0 &&
        Number.isFinite(raw.position) &&
        raw.position >= 0 &&
        Number.isFinite(Date.parse(raw.updated))
      ) {
        const updated = Date.parse(raw.updated)
        if (track === undefined) missing = updated
        else position = { track, ms: Math.round(raw.position * 1000), updated }
      }
    } catch {
      // A damaged position never invalidates the library.
    }
    result[book.id] = {
      id: book.id,
      title: book.title,
      author: book.author,
      rate: bookRate(book.id),
      position,
      missing,
      tracks: book.tracks.map((track, i) => ({
        path: track.path,
        filename: track.filename,
        title: chapterTitle(track.filename, i),
      })),
    }
  }
  return result
}

export function validNativeState(state: NativePlaybackState, book: FsBookMeta): boolean {
  return (
    state.bookId === book.id &&
    Number.isInteger(state.trackIndex) &&
    state.trackIndex >= 0 &&
    state.trackIndex < book.tracks.length &&
    Number.isFinite(state.seconds) &&
    state.seconds >= 0 &&
    Number.isFinite(state.duration) &&
    state.duration >= 0
  )
}
