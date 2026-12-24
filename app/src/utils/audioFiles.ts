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

/** "Author - Title" → both, otherwise the whole name is the title. A picked folder is named after the book. */
export function guessBookMeta(file: File): { title: string; author: string } {
  const folder = file.webkitRelativePath?.split('/').slice(0, -1)[0]
  const name = folder || file.name.replace(/\.[^.]+$/, '')
  const [author, ...title] = name.split(' - ')
  return title.length ? { author: author!.trim(), title: title.join(' - ').trim() } : { author: '', title: name }
}
