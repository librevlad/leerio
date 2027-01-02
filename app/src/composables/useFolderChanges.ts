/** Files were added to the folder of a book, renamed in it or removed from it: the book follows, and all that is kept about its chapters */
import { useI18n } from 'vue-i18n'
import { exclusive } from '../utils/exclusive'
import { marksAfter, ownNames } from '../utils/places'
import { useFileScanner, type FolderChange } from './useFileScanner'
import { useLocalData } from './useLocalData'
import { settleNativePlace, usePlayer } from './usePlayer'
import { recordsChanged } from './useRecords'
import type { FsBookMeta } from '../types'

export function useFolderChanges() {
  const { t } = useI18n()
  const { folderChanges, folderChange, getFsBook, saveFsBook } = useFileScanner()
  const local = useLocalData()
  const player = usePlayer()

  /** Of chapters that are gone, when other files have their names now: such a bookmark cannot wait for its file */
  async function lostMarks({ book: { id, tracks }, order }: FolderChange): Promise<number> {
    const after = marksAfter(order, ownNames(tracks), ownNames(getFsBook(id)?.tracks ?? []), true)
    return (await local.getBookmarks(id)).filter((mark) => !after(mark)).length
  }

  /** False: the listener keeps the book as it was, for the bookmarks that would be lost */
  async function apply(change: FolderChange): Promise<boolean> {
    const { book, order } = change
    const { id, title, tracks } = book
    const lost = await lostMarks(change)
    if (lost && !confirm(t('scan.lostBookmarks', { title, n: lost }))) return false
    const isPlaying = player.currentBook.value?.id === id
    const isOpen = isPlaying && player.currentTrackIndex.value >= 0
    if (isOpen && !order.includes(player.currentTrackIndex.value)) player.closePlayer()
    const before = getFsBook(id)?.tracks ?? []
    await settleNativePlace(id, before).catch(() => {})
    const undo = await local.moveChapters(id, order, ownNames(tracks), ownNames(before))
    try {
      saveFsBook(book)
    } catch (error) {
      await undo()
      throw error
    }
    player.reorderTracks(id, order, tracks)
    recordsChanged()
    return true
  }

  /** One at a time, by what the folder and the book are then: an order applied twice moves the bookmarks twice */
  const follow = (id: string, isWanted: (change: FolderChange) => boolean = () => true) =>
    exclusive('leerio-folders', async () => {
      const change = await folderChange(id)
      return change && isWanted(change) && (await apply(change)) ? change.book : undefined
    }).catch(() => undefined)

  /** The books that are others now. One that could not be saved waits for the next scan */
  async function applyFolderChanges(): Promise<FsBookMeta[]> {
    const ids = new Set(folderChanges.value.map(({ book }) => book.id))
    folderChanges.value = []
    const updated: FsBookMeta[] = []
    for (const id of ids) {
      const book = await follow(id)
      if (book) updated.push(book)
    }
    return updated
  }

  /** The chapter in the player did not open: its file may have come back or have another name now */
  async function followFolder(id: string): Promise<void> {
    await follow(id, ({ order }) => {
      if (player.currentBook.value?.id !== id) return false
      return !!player.chapterMissing.value || order.includes(player.currentTrackIndex.value)
    })
  }

  /** The chapter a book opens at is not known here: its file may have come since. Nothing is asked at that moment */
  const takeNewFiles = (id: string): Promise<void> =>
    exclusive('leerio-folders', async () => {
      const change = await folderChange(id)
      if (change && !(await lostMarks(change))) await apply(change)
    })

  return { applyFolderChanges, followFolder, takeNewFiles }
}
