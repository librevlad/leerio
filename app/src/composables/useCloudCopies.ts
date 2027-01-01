import { computed } from 'vue'
import { useFileScanner } from './useFileScanner'
import { useLocalBooks } from './useLocalBooks'
import { useUserBooks } from './useUserBooks'

/** Books of the device and their copies on the server, as the server's list has them */
export function useCloudCopies() {
  const { userBooks, loadUserBooks } = useUserBooks()
  const { localBooks } = useLocalBooks()
  const { fsBooks, linkToCloud } = useFileScanner()

  /** Id of a book here → id of its copy */
  const copies = computed(() => {
    const uploaded = new Set(userBooks.value.map((book) => book.id))
    return new Map(
      [...localBooks.value, ...Object.values(fsBooks.value)].flatMap(({ id, cloudId }) =>
        cloudId && uploaded.has(cloudId) ? [[id, cloudId]] : [],
      ),
    )
  })

  /** A book sent without the id of its copy being kept is known again by what was sent */
  async function loadCopies() {
    await loadUserBooks()
    for (const { id, synced, cloudId, title, author, tracks } of Object.values(fsBooks.value)) {
      if (!synced || cloudId) continue
      const known = new Set(copies.value.values())
      const copy = userBooks.value.find(
        (book) =>
          book.source === 'cloud-sync' &&
          !known.has(book.id) &&
          book.title === title &&
          book.author === author &&
          book.mp3_count === tracks.length,
      )
      try {
        if (copy) linkToCloud(id, copy.id)
      } catch {
        /* Full storage: the next look at the list finds it again. */
      }
    }
  }

  return { copies, loadCopies }
}
