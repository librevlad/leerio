import { computed } from 'vue'
import { ApiError } from '@/utils/apiError'
import { useFileScanner } from './useFileScanner'
import { useLocalBooks } from './useLocalBooks'
import { useUserBooks } from './useUserBooks'

/** Books of the device and their copies on the server, as the server's list has them */
export function useCloudCopies() {
  const { userBooks, loaded, loadUserBooks } = useUserBooks()
  const { localBooks, linkToCloud: linkLocal, markSent: markLocal } = useLocalBooks()
  const { fsBooks, linkToCloud: linkFolder, markSent: markFolder } = useFileScanner()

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
    const sent = [...localBooks.value, ...Object.values(fsBooks.value)]
    for (const { id, synced, namesakes, cloudId, title, author, tracks } of sent) {
      const isLocal = id.startsWith('lb:')
      const source = isLocal ? 'upload' : 'cloud-sync'
      const linkToCloud = isLocal ? linkLocal : linkFolder
      if (!synced || cloudId) continue
      const known = new Set(copies.value.values())
      const copy = userBooks.value.find(
        (book) =>
          book.source === source &&
          !known.has(book.id) &&
          !namesakes?.includes(book.id) &&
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

  const markerOf = (id: string) => (id.startsWith('lb:') ? markLocal : markFolder)

  /** Right before a book is sent. What the server has under its name already is another book */
  async function beginSending({ id, title }: { id: string; title: string }) {
    if (!loaded.value) await loadUserBooks()
    const namesakes = userBooks.value.filter((book) => book.title === title).map((book) => book.id)
    markerOf(id)(id, namesakes)
  }

  /** Sending has failed. True: the server has the book all the same */
  async function wasTaken(id: string, error: unknown): Promise<boolean> {
    if (error instanceof ApiError && error.status < 500) markerOf(id)(id)
    else await loadCopies()
    return copies.value.has(id)
  }

  return { copies, loadCopies, beginSending, wasTaken }
}
