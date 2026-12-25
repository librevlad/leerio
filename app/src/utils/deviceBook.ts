import type { Book } from '../types'

/** A book kept on the device, in the shape the screens and the player take */
export function deviceBook(meta: { id: string; title: string; author: string; tracks: unknown[] }): Book {
  return {
    id: meta.id,
    title: meta.title,
    author: meta.author,
    folder: '',
    category: '',
    reader: '',
    path: '',
    progress: 0,
    tags: [],
    note: '',
    mp3_count: meta.tracks.length,
  }
}
