import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = await vi.hoisted(async () => (await import('../test/disk')).fakeDisk())
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: disk.Filesystem,
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE' },
}))

const { countWritten, deleteWritten } = await import('./writtenFiles')

const folderPath = 'Audiobooks/Шевченко - Кобзар'
const mark = { size: 10, modified: 1000 }
const track = (path: string, written: typeof mark | null = mark) => ({
  index: 0,
  filename: path.split('/').pop()!,
  path,
  duration: 0,
  ...(written ? { written } : {}),
})
const put = (path: string, size = 10, mtime = 1000) => disk.files.set(path, { size, mtime })

beforeEach(() => {
  disk.clear()
  vi.clearAllMocks()
})

describe('files Leerio wrote', () => {
  it('go with the folders they leave empty', async () => {
    const paths = [`${folderPath}/CD1/01.mp3`, `${folderPath}/CD2/01.mp3`]
    for (const path of paths) put(path)
    for (const dir of [folderPath, `${folderPath}/CD1`, `${folderPath}/CD2`, 'Audiobooks']) disk.folders.add(dir)
    const book = { folderPath, tracks: paths.map((path) => track(path)) }
    expect(await countWritten(book)).toBe(2)
    await deleteWritten(book)
    expect([...disk.files.keys()]).toEqual([])
    expect([...disk.folders]).toEqual(['Audiobooks'])
  })

  it('a folder with a file of the listener stays, and so does the file', async () => {
    put(`${folderPath}/01.mp3`)
    put(`${folderPath}/cover.jpg`)
    await deleteWritten({ folderPath, tracks: [track(`${folderPath}/01.mp3`)] })
    expect([...disk.files.keys()]).toEqual([`${folderPath}/cover.jpg`])
  })

  it.each([
    ['another size', 11, 1000],
    ['another time', 10, 2000],
  ])('a file put in place of one (%s) stays', async (_name, size, mtime) => {
    put(`${folderPath}/01.mp3`, size, mtime)
    const book = { folderPath, tracks: [track(`${folderPath}/01.mp3`)] }
    expect(await countWritten(book)).toBe(0)
    await deleteWritten(book)
    expect(disk.Filesystem.deleteFile).not.toHaveBeenCalled()
    expect(disk.files.size).toBe(1)
  })

  it('a file without a mark, or with one that says nothing, is the listener’s own', async () => {
    put(`${folderPath}/01.mp3`)
    put(`${folderPath}/02.mp3`, 10, 0)
    const book = {
      folderPath,
      tracks: [track(`${folderPath}/01.mp3`, null), track(`${folderPath}/02.mp3`, { size: 10, modified: 0 })],
    }
    expect(await countWritten(book)).toBe(0)
    await deleteWritten(book)
    expect(disk.files.size).toBe(2)
  })

  it.each([
    [folderPath, 'Audiobooks/Інша/01.mp3'],
    [folderPath, 'Download/01.mp3'],
    [folderPath, `${folderPath}/../Інша/01.mp3`],
    [folderPath, `${folderPath}2/01.mp3`],
    [folderPath, `${folderPath}//01.mp3`],
    ['Audiobooks', 'Audiobooks/01.mp3'],
    ['Audiobooks/..', 'Audiobooks/../01.mp3'],
    ['Audiobooks/А/Б', 'Audiobooks/А/Б/01.mp3'],
    ['Download/Книга', 'Download/Книга/01.mp3'],
    ['Music/Книга', 'Music/Книга/01.mp3'],
    ['Audiobooks/01.mp3', 'Audiobooks/01.mp3'],
  ])('nothing is deleted outside the folder of the book: %s, %s', async (folder, path) => {
    put(path)
    const book = { folderPath: folder, tracks: [track(path)] }
    expect(await countWritten(book)).toBe(0)
    await deleteWritten(book)
    expect(disk.Filesystem.deleteFile).not.toHaveBeenCalled()
    expect(disk.Filesystem.rmdir).not.toHaveBeenCalled()
  })

  it('a file Android keeps is an error, also when the phone says it went', async () => {
    const path = `${folderPath}/01.mp3`
    put(path)
    disk.foreign.add(path)
    const book = { folderPath, tracks: [track(path)] }
    await expect(deleteWritten(book)).rejects.toThrow()
    disk.Filesystem.deleteFile.mockResolvedValueOnce(undefined)
    await expect(deleteWritten(book)).rejects.toThrow()
    expect(disk.files.has(path)).toBe(true)
  })
})
