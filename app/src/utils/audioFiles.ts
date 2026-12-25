const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'm4b', 'ogg', 'opus', 'flac', 'wav']

/** For a file input: extensions, plus the type for pickers that hide what they do not know by extension */
export const AUDIO_ACCEPT = [...AUDIO_EXTENSIONS.map((ext) => `.${ext}`), 'audio/*'].join(',')
export const AUDIO_FORMATS = AUDIO_EXTENSIONS.map((ext) => ext.toUpperCase()).join(', ')

/** The server unpacks archives, the device does not */
export const UPLOAD_ACCEPT = `${AUDIO_EXTENSIONS.map((ext) => `.${ext}`).join(',')},.zip`
export const UPLOAD_FORMATS = `${AUDIO_FORMATS}, ZIP`

const extension = (name: string) => name.split('.').pop()!.toLowerCase()

export const isAudioFile = (file: Pick<File, 'name' | 'type'>) =>
  AUDIO_EXTENSIONS.includes(extension(file.name)) || file.type.startsWith('audio/')

export const isUploadable = (file: Pick<File, 'name'>) =>
  AUDIO_EXTENSIONS.includes(extension(file.name)) || extension(file.name) === 'zip'

export const stripAudioExtension = (name: string) =>
  name.replace(new RegExp(`\\.(${AUDIO_EXTENSIONS.join('|')})$`, 'i'), '')

/** A picked folder gives "Book/CD 2/01.mp3", picked files only their names */
export const filePath = (file: File) => file.webkitRelativePath || file.name

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Reading order of file names or paths: "2" before "10", "CD 2/01" before "CD 10/01" */
export function compareFileNames(a: string, b: string): number {
  return collator.compare(stripAudioExtension(a), stripAudioExtension(b)) || collator.compare(a, b)
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list]
  if (to < 0 || to >= next.length) return next
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/**
 * Names of a book's chapters by the paths of its files. Parts of a book often repeat them ("CD 1/01", "CD 2/01"):
 * then the folder inside the book is said too.
 */
export function chapterFileNames(paths: string[]): string[] {
  const split = paths.map((path) => path.split('/'))
  const names = split.map((parts) => parts[parts.length - 1]!)
  if (new Set(names).size === names.length) return names
  let shared = 0
  while (split.every((parts) => parts.length > shared + 1 && parts[shared] === split[0]![shared])) shared++
  return split.map((parts) => parts.slice(shared).join(' - '))
}

/** What the listener typed, as a file name: every screen shows it without the extension */
export function renamedChapter(filename: string, name: string): string {
  return name + (/\.\w+$/.exec(filename)?.[0] ?? '.mp3')
}

/** "Chapter 3", "CD 1", "007": the number of a part, not the name of a book */
const PART =
  /(^|[\s\-–—_.,;:(#№[])(глава|розділ|раздел|частина|часть|том|chapter|part|track|трек|disc|disk|диск|cd)?[\s.#№]*\d{0,3}[\s)\]]*$/iu

function sharedName(names: string[]): string {
  const [first = '', ...rest] = names
  if (!rest.length) return PART.exec(first)?.index === 0 ? '' : first
  let length = 0
  while (length < first.length && rest.every((name) => name[length] === first[length])) length++
  let shared = first.slice(0, length)
  // The names part in the middle of a word: the word is not common to them
  if (names.some((name) => /\p{L}/u.test(name[length] ?? ''))) shared = shared.replace(/\p{L}+$/u, '')
  let title = ''
  do {
    title = shared
    shared = title.replace(PART, '')
  } while (shared !== title)
  return title.replace(/[\s\-–—_.,;:(#№[]+$/, '')
}

/**
 * Title and author of a book by its files: the folder they came in, otherwise what their names have in common.
 * "Author - Title" gives both; an empty title is one only the listener knows.
 */
export function guessBookMeta(files: File[]): { title: string; author: string } {
  const folder = files[0]?.webkitRelativePath?.split('/').slice(0, -1)[0]
  const name = folder || sharedName(files.map((file) => file.name.replace(/\.[^.]+$/, '')))
  const [author, ...title] = name.split(' - ')
  return title.length ? { author: author!.trim(), title: title.join(' - ').trim() } : { author: '', title: name }
}
