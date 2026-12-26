import { useI18n } from 'vue-i18n'
import { api } from '../api'
import { errorText } from '../utils/errorText'
import { useAuth } from './useAuth'
import { useDownloads } from './useDownloads'
import { useFileScanner } from './useFileScanner'
import { useLocalBooks } from './useLocalBooks'
import { useBookStatus } from './useBookStatus'
import { isCatalogBook, isFolderBook, isServerBook, useLocalData } from './useLocalData'
import { forgetRemotePosition, usePlayer } from './usePlayer'
import { useRecords } from './useRecords'
import { useToast } from './useToast'
import { useUserBooks } from './useUserBooks'

/** Deletes a listener's own book wherever it lives, with everything kept about it */
export function useDeleteBook() {
  const { t } = useI18n()
  const toast = useToast()
  const player = usePlayer()
  const downloads = useDownloads()
  const { removeFsBook } = useFileScanner()
  const { removeLocalBook } = useLocalBooks()
  const { deleteBook: deleteUploaded, userBooks } = useUserBooks()
  const { forgetBook, saveBookRecord } = useRecords()
  const { saveStatus } = useBookStatus()
  const { isLoggedIn } = useAuth()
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
    // Files in the device's own folders stay: a scan brings the book back
    const inFolder = id.startsWith('fs:')
    if (!confirm(t(inFolder ? 'myLibrary.removeFsConfirm' : 'book.confirmDelete', { title }))) return false
    try {
      await removeFromItsPlace(id)
      // Closing saves the place once more: the rest is forgotten after it
      if (player.currentBook.value?.id === id) player.closePlayer()
      await forgetBook(id)
      // The server deletes the place of a book of its own by itself
      if (isFolderBook(id) && isLoggedIn.value) await forgetRemotePosition(id).catch(() => {})
    } catch (e) {
      toast.error(isServerBook(id) ? errorText(e) : t('myLibrary.deleteError'))
      return false
    }
    toast.success(t(inFolder ? 'myLibrary.removedFs' : 'book.deleted'))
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
