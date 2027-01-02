import { beforeEach, describe, expect, it, vi } from 'vitest'

const narration = vi.hoisted(() => ({
  getStatus: vi.fn(),
  start: vi.fn(),
  clearStatus: vi.fn(async () => {}),
  addListener: vi.fn(async () => ({})),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => narration,
}))
vi.mock('@capacitor/filesystem', () => ({ Filesystem: {}, Directory: {} }))

const { useNarration } = await import('./useNarration')
const { useFileScanner } = await import('./useFileScanner')

const id = 'fs:Кобзар'
const dir = 'Audiobooks/Кобзар'
const scanner = useFileScanner()
const book = () => scanner.getFsBook(id)!
const own = { index: 0, filename: '00 Вступ.mp3', path: `${dir}/00 Вступ.mp3`, duration: 0 }

/** A paused narration with so many chapters ready */
function paused(ready: number) {
  const files = Array.from({ length: ready }, (_, index) => {
    return { index, title: '', path: `${dir}/0${index + 1}.m4a`, durationMs: 1000, size: 5, modified: 1000 }
  })
  narration.getStatus.mockResolvedValue({ state: 'error', resumeAvailable: true, dir, title: 'Кобзар', files })
}

beforeEach(() => {
  localStorage.clear()
  scanner.fsBooks.value = {}
})

describe('a book that is being narrated, when the app opens again', () => {
  it('keeps the corrections and a file the listener has put into its folder', async () => {
    paused(1)
    await useNarration().sync()
    scanner.saveFsBook({ ...book(), title: 'Мій Кобзар', tracks: [own, { ...book().tracks[0]!, index: 1 }] })
    paused(2)
    await useNarration().sync()
    expect(book().title).toBe('Мій Кобзар')
    expect(book().tracks.map(({ index, path }) => [index, path])).toEqual([
      [0, own.path],
      [1, `${dir}/01.m4a`],
      [2, `${dir}/02.m4a`],
    ])
  })

  it('a scan that came first knows nothing of who wrote the files: the narration does', async () => {
    const found = { index: 0, filename: '01.m4a', path: `${dir}/01.m4a`, duration: 0 }
    const tracks = [found, { ...own, index: 1 }]
    scanner.saveFsBook({ id, title: 'Кобзар', author: '', folderPath: dir, tracks, sizeBytes: 5, addedAt: '' })
    paused(1)
    await useNarration().sync()
    expect(book().tracks.map((track) => track.written)).toEqual([{ size: 5, modified: 1000 }, undefined])
  })

  it('a folder that was gone is made anew: nothing of the former files is left', async () => {
    paused(3)
    await useNarration().sync()
    narration.start.mockResolvedValueOnce({ dir })
    await useNarration().start({ title: 'Кобзар', author: '', chapters: [] }, {} as never, {} as never)
    paused(1)
    await useNarration().sync()
    expect(book().tracks).toHaveLength(1)
  })
})
