import { ref, computed } from 'vue'
import { api } from '../api'
import type { Book } from '../types'
import { compareNames } from '../utils/search'
import { useBookStatus } from './useBookStatus'
import { useLocalData } from './useLocalData'
import { takeCatalog, unlessEnded } from './useServerNumbers'

const books = ref<Book[]>([])
const loading = ref(false)
/** Why there is nothing to show; null while there are books or none were asked for */
const error = ref<unknown>(null)
let inflight: Promise<void> | null = null

const inOrder = (list: Book[]) => list.sort((a, b) => compareNames(a.title, b.title))

export function useBooks() {
  const localData = useLocalData()
  const { withStatus } = useBookStatus()

  async function fetchCatalog() {
    try {
      const fresh = inOrder(await api.getBooks())
      await takeCatalog(fresh).catch(unlessEnded)
      books.value = await withStatus(fresh)
      error.value = null
    } catch (e) {
      // A failed refresh keeps the list that is on the screen
      if (!books.value.length) books.value = await withStatus(inOrder(await localData.getBooks().catch(() => [])))
      error.value = books.value.length ? null : e
    }
  }

  function load(): Promise<void> {
    loading.value = true
    inflight ??= fetchCatalog().finally(() => {
      loading.value = false
      inflight = null
    })
    return inflight
  }

  const categories = computed(() => {
    const set = new Set(books.value.map((b) => b.category))
    return Array.from(set).sort((a, b) => {
      if (a === 'Другое') return 1
      if (b === 'Другое') return -1
      return a.localeCompare(b)
    })
  })

  return { books, loading, error, load, categories }
}
