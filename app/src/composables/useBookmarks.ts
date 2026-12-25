/** Bookmarks of one book: add, change the note, delete */
import { ref, watch, type Ref } from 'vue'
import type { Bookmark } from '../types'
import { useLocalData } from './useLocalData'
import { useRecords } from './useRecords'

export function useBookmarks(bookId: Ref<string | undefined>) {
  const local = useLocalData()
  const { version, addBookmark, editBookmark, removeBookmark } = useRecords()
  const bookmarks = ref<Bookmark[]>([])

  async function load() {
    const id = bookId.value
    const list = id ? await local.getBookmarks(id).catch(() => []) : []
    if (id !== bookId.value) return
    bookmarks.value = list.sort((a, b) => a.track - b.track || a.time - b.time)
  }

  /** `change` of the book that is open now, on the screen by the time it is done */
  async function change(action: (id: string) => Promise<unknown>) {
    if (!bookId.value) return
    await action(bookId.value)
    await load()
  }

  const add = (track: number, time: number, note = '') =>
    change((id) => addBookmark({ bookId: id, track, time, note, ts: new Date().toISOString() }))
  /** `mark` as it was when the listener began to change it */
  const setNote = (mark: Bookmark, note: string) => change((id) => editBookmark({ ...mark, bookId: id }, note))
  const remove = (mark: Bookmark) => change((id) => removeBookmark({ ...mark, bookId: id }))

  watch([bookId, version], load, { immediate: true })

  return { bookmarks, load, add, setNote, remove }
}
