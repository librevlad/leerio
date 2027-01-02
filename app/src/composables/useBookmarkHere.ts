/** The bookmarks of the book in the player, and a bookmark at the place being listened to */
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { marksIn, ownNames } from '../utils/places'
import type { Bookmark } from '../types'
import { useBookmarks } from './useBookmarks'
import { hasOwnFiles } from './useLocalData'
import { usePlayer } from './usePlayer'
import { useToast } from './useToast'

/** Seconds of listening within which another press means the same bookmark */
const SAME_SPOT = 3
const SHOWN_MS = 2000

export function useBookmarkHere() {
  const { t } = useI18n()
  const toast = useToast()
  const { currentBook, chapterMissing, tracks, currentTrackIndex, currentTime, playbackRate, isLoading } = usePlayer()
  const list = useBookmarks(computed(() => currentBook.value?.id))
  /** The number of its chapter in the player. undefined: its file is not here */
  const chapterOf = computed(() => marksIn(tracks.value))
  const bookmarks = computed(() => {
    const place = new Map(list.bookmarks.value.map((mark) => [mark, chapterOf.value(mark) ?? mark.track]))
    return [...place.keys()].sort((a, b) => place.get(a)! - place.get(b)! || a.time - b.time)
  })

  /** The place is marked: shown for a moment after a press */
  const justMarked = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(timer))
  watch(
    () => currentBook.value?.id,
    () => {
      clearTimeout(timer)
      justMarked.value = false
    },
    { flush: 'sync' },
  )

  function showMarked() {
    justMarked.value = true
    clearTimeout(timer)
    timer = setTimeout(() => (justMarked.value = false), SHOWN_MS)
  }

  /** On its way to the storage, not in the list yet */
  const saving = new Set<Pick<Bookmark, 'track' | 'filename' | 'time'> & { book: string }>()

  async function addHere() {
    if (!currentBook.value || isLoading.value || chapterMissing.value) return
    const book = currentBook.value.id
    const track = currentTrackIndex.value
    const filename = hasOwnFiles(book) ? ownNames(tracks.value)[track] : undefined
    const here = { book, track, filename, time: currentTime.value }
    const trackOf = chapterOf.value
    const marks = await list.marksOf(here.book).catch(() => [])
    const isHere = () => currentBook.value?.id === here.book
    const near = (b: Pick<Bookmark, 'track' | 'filename' | 'time'>) =>
      trackOf(b) === track && Math.abs(b.time - here.time) < SAME_SPOT * playbackRate.value
    if (marks.some(near) || [...saving].some((mark) => mark.book === here.book && near(mark)))
      return isHere() && showMarked()
    saving.add(here)
    try {
      await list.add(track, here.time, '', filename, book)
      if (isHere()) showMarked()
      toast.success(t('player.bookmarkAdded'))
    } catch {
      toast.error(t('player.bookmarkError'))
    } finally {
      saving.delete(here)
    }
  }

  return { ...list, bookmarks, chapterOf, justMarked, addHere }
}
