/**
 * Bookmarks of one book: add, change the note, delete.
 *
 * The phone's list is the one the screens read; the server copy (catalog books of a signed-in
 * listener) follows it. A change made offline stays marked here and `reconcileBookmarks`,
 * called by sync, brings both sides together.
 */
import { ref, watch, type Ref } from 'vue'
import { api } from '../api'
import type { Bookmark, ServerBookmark } from '../types'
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
    ts: row.created_at,
  }
}

export function useBookmarks(bookId: Ref<string | undefined>) {
  const local = useLocalData()
  const { isLoggedIn } = useAuth()
  const { isOnline } = useNetwork()
  const bookmarks = ref<Bookmark[]>([])

  const canPush = (id: string) => isLoggedIn.value && isOnline.value && isCatalogBook(id)

  async function load() {
    const id = bookId.value
    const list = id ? await local.getBookmarks(id).catch(() => []) : []
    if (id !== bookId.value) return
    bookmarks.value = list.sort((a, b) => a.track - b.track || a.time - b.time)
  }

  function changed() {
    bookmarksChanged()
    return load()
  }

  async function add(track: number, time: number, note = '') {
    const id = bookId.value
    if (!id) return
    const entry = await local.addBookmark(id, { track, time, note, ts: new Date().toISOString() })
    await changed()
    if (!canPush(id)) return
    try {
      const row = await api.addBookmark(id, track, time, note)
      await local.patchBookmark(id, entry.id, { serverId: row.id })
      await changed()
    } catch {
      /* sync pushes it later */
    }
  }

  async function setNote(bm: Bookmark, note: string) {
    const id = bookId.value
    if (!id) return
    await local.patchBookmark(id, bm.id, { note, dirty: true })
    await changed()
    const { serverId } = bookmarks.value.find((b) => b.id === bm.id) ?? bm
    if (!serverId || !canPush(id)) return
    try {
      await api.updateBookmark(serverId, note)
      await local.patchBookmark(id, bm.id, { dirty: undefined })
    } catch {
      /* sync pushes it later */
    }
  }

  async function remove(bm: Bookmark) {
    const id = bookId.value
    if (!id) return
    const serverId = bookmarks.value.find((b) => b.id === bm.id)?.serverId ?? bm.serverId
    if (!serverId) {
      await local.removeBookmark(id, bm.id)
      return changed()
    }
    await local.patchBookmark(id, bm.id, { deleted: true })
    await changed()
    if (!canPush(id)) return
    try {
      await api.removeBookmark(serverId)
      await local.removeBookmark(id, bm.id)
    } catch {
      /* sync deletes it later */
    }
  }

  watch([bookId, version], load, { immediate: true })

  return { bookmarks, load, add, setNote, remove }
}

/** Push what changed here, take what changed elsewhere. */
export async function reconcileBookmarks(local: ReturnType<typeof useLocalData>): Promise<void> {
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
        if (bm.serverId && !row) continue // deleted on another device
        if (bm.deleted) {
          if (row) await api.removeBookmark(row.id)
          continue
        }
        if (!row) {
          const added = await api.addBookmark(bookId, bm.track, bm.time, bm.note)
          after.push({ ...bm, serverId: added.id, dirty: undefined })
          continue
        }
        if (bm.dirty) await api.updateBookmark(row.id, bm.note)
        after.push({ ...bm, serverId: row.id, note: bm.dirty ? bm.note : row.note, dirty: undefined })
      } catch {
        after.push(bm) // the next sync tries again
      }
    }
    await local.mergeBookmarks(bookId, before, [...after, ...rows.map(fromServer)])
  }
  bookmarksChanged()
}
