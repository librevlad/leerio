import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({ request: vi.fn(async () => ({ granted: true })) }),
}))
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: {
    readdir: vi.fn(),
    stat: vi.fn(),
    getUri: vi.fn(),
    mkdir: vi.fn(),
    requestPermissions: vi.fn(async () => ({ publicStorage: 'granted' })),
  },
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE' },
}))
import { Filesystem } from '@capacitor/filesystem'
import { useFileScanner, isLikelyNotBook } from '../composables/useFileScanner'

const files = [
  { name: 'Simple Book.m4b', type: 'file', size: 4379 },
  { name: 'Music Theory.m4b', type: 'file', size: 4379 },
  { name: 'Recording History.m4b', type: 'file', size: 4379 },
  { name: 'Ordinary Song.mp3', type: 'file', size: 3212 },
]
const titles = ['Music Theory', 'Ordinary Song', 'Recording History', 'Simple Book']
beforeEach(() => {
  localStorage.clear()
  vi.mocked(Filesystem.readdir).mockImplementation((async ({ path }: { path: string }) => {
    if (path !== 'Audiobooks') throw new Error('ENOENT')
    return { files }
  }) as unknown as typeof Filesystem.readdir)
})

describe('t_19524101 standalone root review', () => {
  it('discovers every audio file lying in Audiobooks/', async () => {
    const books = await useFileScanner().scan()
    expect(books.map((b) => b.title).sort()).toEqual(titles)
    expect(new Set(books.map((b) => b.id)).size).toBe(4)
    expect(books.every((b) => b.tracks.length === 1 && b.tracks[0]?.path === b.folderPath)).toBe(true)
  })
  it('automatically selects every one of them regardless of title keyword', async () => {
    const books = await useFileScanner().scan()
    const selected = books
      .filter((b) => !isLikelyNotBook(b.folderPath, b.tracks))
      .map((b) => b.title)
      .sort()
    expect(selected).toEqual(titles)
  })
  it('keeps keyword folders and folders with a single MP3 out', () => {
    expect(isLikelyNotBook('Music/Album', [{ filename: 'Music.m4b', path: 'Music/Album/Music.m4b' }])).toBe(true)
    expect(
      isLikelyNotBook('Audiobooks/Music Collection.m4b', [
        { filename: 'Music.m4b', path: 'Audiobooks/Music Collection.m4b/Music.m4b' },
      ]),
    ).toBe(true)
    expect(isLikelyNotBook('Audiobooks/Song', [{ filename: 'Song.mp3', path: 'Audiobooks/Song/Song.mp3' }])).toBe(true)
  })
})
