import { Filesystem, Directory } from '@capacitor/filesystem'
import type { FileMark, FsTrack } from '../types'

/** A book folder Leerio makes is right inside Audiobooks/ */
const BOOK_FOLDER = /^Audiobooks\/(?!\.{1,2}$)[^/\\\0]+$/

interface Files {
  folderPath: string
  tracks: Pick<FsTrack, 'path' | 'written'>[]
}

const at = (path: string) => ({ path, directory: Directory.ExternalStorage })
const parent = (path: string) => path.slice(0, path.lastIndexOf('/'))

/** Size and time of a file on the device; nothing when it is not there */
export async function fileMark(path: string): Promise<FileMark | undefined> {
  try {
    const { type, size, mtime } = await Filesystem.stat(at(path))
    return type === 'directory' ? undefined : { size, modified: mtime }
  } catch {
    return undefined
  }
}

/** Still the file Leerio left there: one put in its place has another time or size */
async function untouched(path: string, mark: FileMark): Promise<boolean> {
  const now = await fileMark(path)
  return !!now && mark.modified > 0 && now.size === mark.size && now.modified === mark.modified
}

function marked({ folderPath, tracks }: Files): { path: string; mark: FileMark }[] {
  if (!BOOK_FOLDER.test(folderPath)) return []
  const inside = (path: string) =>
    path.startsWith(`${folderPath}/`) &&
    !/[\\\0]/.test(path) &&
    !path.split('/').some((part) => !part || part === '.' || part === '..')
  return tracks.flatMap(({ path, written }) => (written && inside(path) ? [{ path, mark: written }] : []))
}

/** How many files of the book Leerio wrote and nobody has changed since */
export async function countWritten(book: Files): Promise<number> {
  const own = await Promise.all(marked(book).map(({ path, mark }) => untouched(path, mark)))
  return own.filter(Boolean).length
}

/** Deletes those files and the folders they leave empty. Throws when Android does not let one go */
export async function deleteWritten(book: Files): Promise<void> {
  const files = marked(book)
  for (const { path, mark } of files) {
    if (!(await untouched(path, mark))) continue
    await Filesystem.deleteFile(at(path))
    if (await fileMark(path)) throw new Error('File was not deleted')
  }
  await removeEmptyFolders(
    book.folderPath,
    files.map(({ path }) => path),
  )
}

/** The folders of these files up to the book's own, the deepest first */
export async function removeEmptyFolders(folderPath: string, paths: string[]): Promise<void> {
  if (!BOOK_FOLDER.test(folderPath)) return
  const folders = new Set<string>()
  for (const path of paths) {
    for (let dir = parent(path); dir.startsWith(folderPath); dir = parent(dir)) folders.add(dir)
  }
  for (const path of [...folders].sort((a, b) => b.length - a.length)) {
    // Refused for a folder with anything in it
    await Filesystem.rmdir({ ...at(path), recursive: false }).catch(() => {})
  }
}
