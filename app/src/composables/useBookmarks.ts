/**
 * Bookmarks of one book: add, change the note, delete.
 *
 * The phone's list is the one the screens read. `reconcileBookmarks` brings it together with the server's
 * (catalog books of a signed-in listener): after each change and with every sync.
 */
import { ref, watch, type Ref } from 'vue'
import { api } from '../api'
import type { Bookmark, ServerBookmark } from '../types'
import { mergeText } from '../utils/merge'
import { useAuth } from './useAuth'
import { useLocalData } from './useLocalData'
import { useNetwork } from './useNetwork'

/** The server stores positions rounded; two marks this close are the same mark */
const SAME_SPOT_SECONDS = 0.5

/** Grows with every change: a list on another screen is read again */
const version = ref(0)

/** The bookmarks were changed in the storage itself */
export function bookmarksChanged() {
  version.value++
}

/** Only catalog books have statuses, progress and bookmarks on the server */
export function isCatalogBook(bookId: string): boolean {
  return /^\d+$/.test(bookId)
}

function fromServer(row: ServerBookmark): Bookmark {
  return {
    id: row.id,
    serverId: row.id,
    track: row.track_index,
    time: row.position,
    note: row.note,
    base: row.note,
    ts: row.created_at,
  }
}

export function useBookmarks(bookId: Ref<string | undefined>) {
  const local = useLocalData()
  const { isLoggedIn } = useAuth()
  const { isOnline } = useNetwork()
  const bookmarks = ref<Bookmark[]>([])

  async function load() {
    const id = bookId.value
    const list = id ? await local.getBookmarks(id).catch(() => []) : []
    if (id !== bookId.value) return
    bookmarks.value = list.sort((a, b) => a.track - b.track || a.time - b.time)
  }

  /** What was changed here is on the screen by now; the server may know of another change of the same mark */
  async function changed(id: string) {
    bookmarksChanged()
    await load()
    if (!isLoggedIn.value || !isOnline.value || !isCatalogBook(id)) return
    await reconcileBookmarks(local).catch(() => {}) // the next sync tries again
    await load()
  }

  async function add(track: number, time: number, note = '') {
    const id = bookId.value
    if (!id) return
    await local.addBookmark(id, { track, time, note, ts: new Date().toISOString() })
    await changed(id)
  }

  async function setNote(bm: Bookmark, note: string) {
    const id = bookId.value
    if (!id) return
    await local.patchBookmark(id, bm.id, { note })
    await changed(id)
  }

  async function remove(bm: Bookmark) {
    const id = bookId.value
    if (!id) return
    const { serverId } = bookmarks.value.find((b) => b.id === bm.id) ?? bm
    if (serverId) await local.patchBookmark(id, bm.id, { deleted: true })
    else await local.removeBookmark(id, bm.id)
    await changed(id)
  }

  watch([bookId, version], load, { immediate: true })

  return { bookmarks, load, add, setNote, remove }
}

/** One after another: two at once would send a new mark twice */
let running: Promise<unknown> = Promise.resolve()

/** Push what changed here, take what changed elsewhere. */
export function reconcileBookmarks(local: ReturnType<typeof useLocalData>): Promise<void> {
  const next = running.then(() => reconcile(local))
  running = next.catch(() => {})
  return next
}

async function reconcile(local: ReturnType<typeof useLocalData>): Promise<void> {
  const server = await api.getAllBookmarksMap()
  const mine = await local.getAllBookmarks()
  const books = new Set([...Object.keys(server), ...Object.keys(mine).filter(isCatalogBook)])

  for (const bookId of books) {
    const rows = [...(server[bookId] ?? [])]
    const take = (match: (row: ServerBookmark) => boolean) => {
      const i = rows.findIndex(match)
      return i < 0 ? undefined : rows.splice(i, 1)[0]
    }
    const before = mine[bookId] ?? []
    const after: Bookmark[] = []

    // Known rows first, so a new mark next to an old one is not mistaken for it
    for (const bm of [...before].sort((a, b) => Number(!a.serverId) - Number(!b.serverId))) {
      const row = bm.serverId
        ? take((r) => r.id === bm.serverId)
        : take((r) => r.track_index === bm.track && Math.abs(r.position - bm.time) < SAME_SPOT_SECONDS)
      try {
        if (!row) {
          // Deleted here, or on another device while its note was not touched here
          if (bm.deleted || (bm.serverId && bm.note === bm.base)) continue
          const added = await api.addBookmark(bookId, bm.track, bm.time, bm.note)
          after.push({ ...bm, serverId: added.id, base: bm.note })
          continue
        }
        if (bm.deleted && row.note === bm.base) {
          await api.removeBookmark(row.id)
          continue
        }
        const note = bm.deleted ? row.note : (mergeText({ base: bm.base, mine: bm.note, theirs: row.note }) ?? '')
        if (note !== row.note) await api.updateBookmark(row.id, note)
        after.push({ ...bm, serverId: row.id, note, base: note, deleted: undefined })
      } catch {
        after.push(bm) // the next sync tries again
      }
    }
    await local.mergeBookmarks(bookId, before, [...after, ...rows.map(fromServer)])
  }
  bookmarksChanged()
}
