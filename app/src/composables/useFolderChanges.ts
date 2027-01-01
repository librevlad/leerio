/** Files were added to the folder of a book, renamed in it or removed from it: the book follows, and all that is kept about its chapters */
import { useI18n } from 'vue-i18n'
import { ownNames } from '../utils/places'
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

  /** False: the listener keeps the book as it was, for the bookmarks of the chapters that are gone */
  async function apply({ book, order }: FolderChange): Promise<boolean> {
    const { id, title, tracks } = book
    const lost = (await local.getBookmarks(id)).filter((mark) => !order.includes(mark.track)).length
    if (lost && !confirm(t('scan.lostBookmarks', { title, n: lost }))) return false
    const isPlaying = player.currentBook.value?.id === id
    const isOpen = isPlaying && !player.chapterMissing.value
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

  /** The books that are others now. One that could not be saved waits for the next scan */
  async function applyFolderChanges(): Promise<FsBookMeta[]> {
    const updated: FsBookMeta[] = []
    for (const change of folderChanges.value) {
      if (await apply(change).catch(() => false)) updated.push(change.book)
    }
    folderChanges.value = []
    return updated
  }

  /** The chapter in the player did not open: its file may have come back or have another name now */
  async function followFolder(id: string): Promise<void> {
    const change = await folderChange(id).catch(() => undefined)
    if (!change || player.currentBook.value?.id !== id) return
    if (!player.chapterMissing.value && !change.order.includes(player.currentTrackIndex.value)) return
    await apply(change).catch(() => false)
  }

  return { applyFolderChanges, followFolder }
}
