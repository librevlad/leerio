/** Bookmarks of one book: add, change the note, delete */
import { computed, ref, watch, type Ref } from 'vue'
import type { Bookmark } from '../types'
import { useLocalData } from './useLocalData'
import { useRecords } from './useRecords'

export function useBookmarks(bookId: Ref<string | undefined>) {
  const local = useLocalData()
  const { version, addBookmark, editBookmark, removeBookmark } = useRecords()
  const snapshot = ref<{ id: string | undefined; list: Bookmark[] } | null>(null)
  const loaded = computed(() => snapshot.value !== null && snapshot.value.id === bookId.value)
  const bookmarks = computed(() => (loaded.value ? snapshot.value!.list : []))
  let generation = 0
  let pending: { id: string | undefined; done: Promise<void> } | undefined

  function load() {
    const id = bookId.value
    const request = ++generation
    const done = (async () => {
      const list = id ? await local.getBookmarks(id).catch(() => []) : []
      if (request !== generation || id !== bookId.value) return
      snapshot.value = { id, list: list.sort((a, b) => a.track - b.track || a.time - b.time) }
    })().finally(() => {
      if (request === generation) pending = undefined
    })
    pending = { id, done }
    return done
  }

  /** A new book may already have a mark at this position; wait for its own list. */
  async function ensureLoaded() {
    const id = bookId.value
    while (id && id === bookId.value && !loaded.value) {
      await (pending?.id === id ? pending.done : load())
    }
  }

  /** `change` of the book that is open now, on the screen by the time it is done */
  async function change(action: (id: string) => Promise<unknown>, id = bookId.value) {
    if (!id) return
    await action(id)
    await load()
  }

  /** `to`: the book the mark belongs to, when another one may be open by now */
  const add = (track: number, time: number, note = '', filename?: string | null, to?: string) =>
    change((id) => addBookmark({ bookId: id, track, filename, time, note, ts: new Date().toISOString() }), to)
  const marksOf = async (id: string) => {
    if (id === bookId.value) await ensureLoaded()
    return id === bookId.value ? bookmarks.value : local.getBookmarks(id)
  }
  /** `mark` as it was when the listener began to change it */
  const setNote = (mark: Bookmark, note: string) => change((id) => editBookmark({ ...mark, bookId: id }, note))
  const remove = (mark: Bookmark) => change((id) => removeBookmark({ ...mark, bookId: id }))

  watch([bookId, version], load, { immediate: true })

  return { bookmarks, loaded, marksOf, load, add, setNote, remove }
}
