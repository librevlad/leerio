import { computed, ref } from 'vue'
import type { Book, UserBook } from '../types'
import { deviceBook } from '../utils/deviceBook'
import { useBooks } from './useBooks'
import { useFileScanner } from './useFileScanner'
import { useLocalBooks } from './useLocalBooks'
import { useLocalData } from './useLocalData'
import { useUserBooks } from './useUserBooks'

const seen = ref<Book[]>([])

function uploadedBook(book: UserBook): Book {
  return { ...deviceBook({ ...book, tracks: [] }), has_cover: book.has_cover, mp3_count: book.mp3_count }
}

/** Every book this app can name: of the device, of the catalog, uploaded, and the ones opened before */
export function useKnownBooks() {
  const { books: catalog, load } = useBooks()
  const { localBooks } = useLocalBooks()
  const { fsBooks } = useFileScanner()
  const { userBooks } = useUserBooks()
  const local = useLocalData()

  const books = computed(() => {
    const own = [...localBooks.value, ...Object.values(fsBooks.value)].map(deviceBook)
    const all = [...userBooks.value.map(uploadedBook), ...seen.value, ...catalog.value, ...own]
    return new Map(all.map((book) => [book.id, book]))
  })

  async function loadSeen() {
    seen.value = await local.getKnownBooks()
  }

  return { books, loadSeen, loadCatalog: load }
}
