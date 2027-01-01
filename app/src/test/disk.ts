import { vi } from 'vitest'

/** Shared storage of a phone: path → file. Folders are there when they are made or hold a file */
export function fakeDisk() {
  const files = new Map<string, { size: number; mtime: number }>()
  const folders = new Set<string>()
  /** Files of another owner: Android refuses to delete them */
  const foreign = new Set<string>()
  const isFolder = (path: string) => folders.has(path) || [...files.keys()].some((file) => file.startsWith(`${path}/`))
  const Filesystem = {
    stat: vi.fn(async ({ path }: { path: string }) => {
      const file = files.get(path)
      if (file) return { type: 'file', ...file }
      if (isFolder(path)) return { type: 'directory', size: 0, mtime: 0 }
      throw new Error('ENOENT')
    }),
    mkdir: vi.fn(async ({ path }: { path: string }) => {
      if (isFolder(path)) throw new Error('Directory already exists')
      folders.add(path)
    }),
    writeFile: vi.fn(async ({ path, data }: { path: string; data: string }) => {
      files.set(path, { size: data.length, mtime: 1000 })
    }),
    deleteFile: vi.fn(async ({ path }: { path: string }) => {
      if (foreign.has(path) || !files.delete(path)) throw new Error('Delete failed')
    }),
    rmdir: vi.fn(async ({ path, recursive }: { path: string; recursive?: boolean }) => {
      const inside = (other: string) => other.startsWith(`${path}/`)
      if (recursive || [...files.keys(), ...folders].some(inside)) throw new Error('Directory has contents')
      folders.delete(path)
    }),
  }
  const clear = () => [files, folders, foreign].forEach((kept) => kept.clear())
  return { files, folders, foreign, Filesystem, clear }
}
