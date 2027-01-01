import { useI18n } from 'vue-i18n'
import { api } from '../api'
import type { TTSJob } from '../types'
import { ApiError } from '../utils/apiError'
import { errorText } from '../utils/errorText'
import { sessionAccount } from '../utils/sessionAccount'
import { useDownloads } from './useDownloads'
import { useFileScanner } from './useFileScanner'
import { useLocalBooks } from './useLocalBooks'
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
  const { removeFsBook } = useFileScanner()
  const { removeLocalBook } = useLocalBooks()
  const { deleteBook: deleteUploaded, userBooks, ttsJobs, loadUserBooks } = useUserBooks()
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
  }

  async function forgetEverything(id: string) {
    if (isServerBook(id) && downloads.downloadedPart(id)) await downloads.deleteBook(id)
    // Closing saves the place once more: the rest is forgotten after it
    if (player.currentBook.value?.id === id) player.closePlayer()
    await forgetBook(id)
  }

  /** False: the listener said no, or it did not work out and they have been told */
  async function deleteBook({ id, title }: { id: string; title: string }): Promise<boolean> {
    // Files in the device's own folders stay: a scan brings the book back
    const inFolder = id.startsWith('fs:')
    if (!confirm(t(inFolder ? 'myLibrary.removeFsConfirm' : 'book.confirmDelete', { title }))) return false
    try {
      await removeFromItsPlace(id)
      await forgetEverything(id)
      // The server deletes the place of a book of its own by itself
      if (isFolderBook(id)) await forgetPlaceElsewhere(id).catch(() => {})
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

  /** A running one stops and takes its unfinished book along; of a failed one only the row goes */
  async function removeNarration({ id, slug, title, status }: TTSJob) {
    const isRunning = status === 'processing'
    if (isRunning && !confirm(t('myLibrary.cancelNarrationConfirm', { title }))) return
    try {
      await api.removeTTSJob(id)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) return void toast.error(errorText(e))
    }
    ttsJobs.value = ttsJobs.value.filter((job) => job.id !== id)
    await loadUserBooks()
    const bookId = `ub:${sessionAccount()}:${slug}`
    // It was finished before the server heard of the cancel
    if (!isRunning || userBooks.value.some((book) => book.id === bookId)) return
    await forgetEverything(bookId).catch(() => toast.error(t('myLibrary.deleteError')))
  }

  return { deleteBook, takeOutOfLibrary, removeNarration }
}
