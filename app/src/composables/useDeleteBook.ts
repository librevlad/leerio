import { useI18n } from 'vue-i18n'
import { api } from '../api'
import { errorText } from '../utils/errorText'
import { countWritten, deleteWritten } from '../utils/writtenFiles'
import { useDownloads } from './useDownloads'
import { useFileScanner } from './useFileScanner'
import { useLocalBooks } from './useLocalBooks'
import { discardNarration, narrationOf } from './useNarration'
import { useBookStatus } from './useBookStatus'
import { isCatalogBook, isFolderBook, isServerBook, useLocalData } from './useLocalData'
import { forgetPlaceElsewhere, usePlayer } from './usePlayer'
import { useRecords } from './useRecords'
import { useToast } from './useToast'
import { useUserBooks } from './useUserBooks'

/** Deletes a listener's own book wherever it lives, with everything kept about it */
export function useDeleteBook() {
  const { t } = useI18n()
  const toast = useToast()
  const player = usePlayer()
  const downloads = useDownloads()
  const { fsBooks, removeFsBook } = useFileScanner()
  const { removeLocalBook } = useLocalBooks()
  const { deleteBook: deleteUploaded, userBooks } = useUserBooks()
  const { forgetBook, saveBookRecord } = useRecords()
  const { saveStatus } = useBookStatus()
  const { forgetPlace } = useLocalData()

  async function removeFromItsPlace(id: string) {
    if (id.startsWith('fs:')) return removeFsBook(id)
    if (id.startsWith('lb:')) return removeLocalBook(id)
    if (isCatalogBook(id)) {
      await api.deleteOwnedBook(id)
      userBooks.value = userBooks.value.filter((book) => book.id !== id)
    } else {
      await deleteUploaded(id.split(':').slice(2).join(':'))
    }
    if (downloads.downloadedPart(id)) await downloads.deleteBook(id)
  }

  /** False: the listener said no, or it did not work out and they have been told */
  async function deleteBook({ id, title }: { id: string; title: string }): Promise<boolean> {
    const inFolder = id.startsWith('fs:')
    const folder = inFolder ? fsBooks.value[id] : undefined
    const narration = folder ? await narrationOf(folder.folderPath) : 'idle'
    if (narration === 'running') {
      toast.error(t('myLibrary.beingNarrated'))
      return false
    }
    const total = folder?.tracks.length
    const written = folder ? await countWritten(folder) : 0
    // Files of the listener's own stay: a scan brings the book back
    let question = inFolder ? 'myLibrary.removeFsConfirm' : 'book.confirmDelete'
    if (written) question = written === total ? 'myLibrary.deleteFilesConfirm' : 'myLibrary.deleteSomeFilesConfirm'
    if (!confirm(t(question, { title, n: written, total }))) return false
    let filesStay = inFolder && !written
    if (folder && written) {
      try {
        await deleteWritten(folder)
      } catch {
        // After a reinstall the files are no longer the app's: Android keeps them
        if (!confirm(t('myLibrary.filesStayConfirm', { title }))) return false
        filesStay = true
      }
    }
    try {
      await removeFromItsPlace(id)
      // Left behind, the stopped job would bring the book back
      if (narration !== 'idle') await discardNarration().catch(() => {})
      // Closing saves the place once more: the rest is forgotten after it
      if (player.currentBook.value?.id === id) player.closePlayer()
      await forgetBook(id)
      // The server deletes the place of a book of its own by itself
      if (isFolderBook(id)) await forgetPlaceElsewhere(id).catch(() => {})
    } catch (e) {
      toast.error(isServerBook(id) ? errorText(e) : t('myLibrary.deleteError'))
      return false
    }
    toast.success(t(filesStay ? 'myLibrary.removedFs' : 'book.deleted'))
    return true
  }

  /** A book of the catalog belongs to no one: what goes is what put it into this listener's library */
  async function takeOutOfLibrary({ id, title }: { id: string; title: string }) {
    if (!confirm(t('myLibrary.removeConfirm', { title }))) return
    try {
      await saveStatus(id, undefined)
      if (player.currentBook.value?.id === id) player.closePlayer()
      await forgetPlace(id)
      await saveBookRecord('progress', id, 0)
      await saveBookRecord('tags', id, [])
      toast.success(t('myLibrary.removedFs'))
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  return { deleteBook, takeOutOfLibrary }
}
