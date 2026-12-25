import { shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import { compareFileNames, filePath, guessBookMeta, moveItem } from '../utils/audioFiles'

/** Files picked for a new book, in the order they will play */
export function useChapterFiles(accepts: (file: File) => boolean) {
  const files = shallowRef<File[]>([])
  // Files picked later join the reading order, unless the listener has set their own
  let ownOrder = false

  const identity = (file: File) => `${filePath(file)}:${file.size}`
  const inOrder = (list: File[]) => [...list].sort((a, b) => compareFileNames(filePath(a), filePath(b)))

  function add(picked: Iterable<File>) {
    const known = new Set(files.value.map(identity))
    const added = [...picked].filter((file) => accepts(file) && !known.has(identity(file)))
    files.value = ownOrder ? [...files.value, ...inOrder(added)] : inOrder([...files.value, ...added])
  }

  function move(from: number, to: number) {
    ownOrder = true
    files.value = moveItem(files.value, from, to)
  }

  function remove(index: number) {
    files.value = files.value.filter((_, i) => i !== index)
    if (!files.value.length) ownOrder = false
  }

  return { files, add, move, remove }
}

/** The files name the book until the listener does */
export function useGuessedMeta(files: ShallowRef<File[]>, title: Ref<string>, author: Ref<string>) {
  let guessed = { title: '', author: '' }
  watch(files, () => {
    const next = guessBookMeta(files.value)
    if (title.value === guessed.title) title.value = next.title
    if (author.value === guessed.author) author.value = next.author
    guessed = next
  })
}
