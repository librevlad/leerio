/** The bookmarks of the book in the player, and a bookmark at the place being listened to */
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBookmarks } from './useBookmarks'
import { usePlayer } from './usePlayer'
import { useToast } from './useToast'

/** Seconds of listening within which another press means the same bookmark */
const SAME_SPOT = 3
const SHOWN_MS = 2000

export function useBookmarkHere() {
  const { t } = useI18n()
  const toast = useToast()
  const { currentBook, chapterMissing, currentTrackIndex, currentTime, playbackRate, isLoading } = usePlayer()
  const list = useBookmarks(computed(() => currentBook.value?.id))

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
  const saving = new Set<{ book: string; track: number; time: number }>()

  async function addHere() {
    if (!currentBook.value || isLoading.value || chapterMissing.value) return
    const here = { book: currentBook.value.id, track: currentTrackIndex.value, time: currentTime.value }
    const marks = await list.marksOf(here.book).catch(() => [])
    const isHere = () => currentBook.value?.id === here.book
    const near = (b: { track: number; time: number }) =>
      b.track === here.track && Math.abs(b.time - here.time) < SAME_SPOT * playbackRate.value
    if (marks.some(near) || [...saving].some((mark) => mark.book === here.book && near(mark)))
      return isHere() && showMarked()
    saving.add(here)
    try {
      await list.add(here.track, here.time, '', here.book)
      if (isHere()) showMarked()
      toast.success(t('player.bookmarkAdded'))
    } catch {
      toast.error(t('player.bookmarkError'))
    } finally {
      saving.delete(here)
    }
  }

  return { ...list, justMarked, addHere }
}
