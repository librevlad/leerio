import { ref } from 'vue'
import { coverUrl, userBookCoverUrl } from '../api'
import { useDownloads } from '../composables/useDownloads'
import { useFileScanner } from '../composables/useFileScanner'
import { useLocalBooks } from '../composables/useLocalBooks'
import { STORAGE } from '../constants/storage'
import type { Book } from '../types'

/** A downloaded book shows the cover that came with it: it needs no connection */
export function serverBookCover(id: string): string {
  const kept = useDownloads().coverOf(id)
  if (kept) return kept
  if (!id.startsWith('ub:')) return coverUrl(id)
  const changed = changedCovers.value[id]
  return userBookCoverUrl(id.split(':')[2] ?? '') + (changed ? `?changed=${changed}` : '')
}

/** When the listener gave the book another cover: a page does not ask twice for the picture of one address */
const changedCovers = ref<Record<string, number>>({})
export const coverChanged = (id: string) => void (changedCovers.value[id] = Date.now())

/** Address of a book's cover wherever the book lives; empty when it has none */
export function bookCover(book: Book): string {
  const { id } = book
  if (id.startsWith('lb:')) return useLocalBooks().getLocalBook(id)?.coverDataUrl ?? ''
  if (id.startsWith('fs:')) {
    const meta = useFileScanner().getFsBook(id)
    if (meta?.coverDataUrl) return meta.coverDataUrl
    // Found online: shown only while the owner allows online covers
    return localStorage.getItem(STORAGE.ONLINE_COVERS) === 'true' ? (meta?.coverUrl ?? '') : ''
  }
  return book.has_cover ? serverBookCover(id) : ''
}

const ARTWORK_SIZE = 512

/** A photo of any size, small enough for the lock screen: Android decodes it whole on every chapter */
export async function shrinkCover(src: string): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()
  const scale = Math.min(1, ARTWORK_SIZE / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(image.naturalWidth * scale)
  canvas.height = Math.round(image.naturalHeight * scale)
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}
