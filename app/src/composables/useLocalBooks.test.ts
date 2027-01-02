import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { LocalBook } from '../types'
import * as idb from '../test/idbMemory'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

// --- In-memory IDB mock ---
let mockStore: Map<string, unknown>

function createMockObjectStore() {
  return {
    put: vi.fn((value: unknown, key: string) => {
      mockStore.set(key, value)
      return { onsuccess: null, onerror: null }
    }),
    get: vi.fn((key: string) => {
      const req = { result: mockStore.get(key), onsuccess: null as (() => void) | null, onerror: null }
      Promise.resolve().then(() => req.onsuccess?.())
      return req
    }),
    delete: vi.fn((key: string) => {
      mockStore.delete(key)
    }),
    getAllKeys: vi.fn(() => {
      const req = {
        result: [...mockStore.keys()] as IDBValidKey[],
        onsuccess: null as (() => void) | null,
        onerror: null,
      }
      Promise.resolve().then(() => req.onsuccess?.())
      return req
    }),
  }
}

function setupIndexedDBMock() {
  const objectStore = createMockObjectStore()
  vi.stubGlobal('indexedDB', {
    open: vi.fn(() => {
      const req = {
        result: {
          transaction: vi.fn(() => {
            const tx = {
              objectStore: vi.fn(() => objectStore),
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
            }
            Promise.resolve().then(() => tx.oncomplete?.())
            return tx
          }),
          createObjectStore: vi.fn(),
        },
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onupgradeneeded: null as (() => void) | null,
      }
      Promise.resolve().then(() => req.onsuccess?.())
      return req
    }),
  })
  return objectStore
}

// Mock crypto.randomUUID
let uuidCounter = 0
vi.stubGlobal('crypto', {
  ...globalThis.crypto,
  randomUUID: () => `test-uuid-${++uuidCounter}`,
})

// Mock URL.createObjectURL / revokeObjectURL on the existing URL class
let blobUrlCounter = 0
const brokenUrls = new Set<string>()
globalThis.URL.createObjectURL = vi.fn((blob: Blob) => {
  const url = `blob:mock-url-${++blobUrlCounter}`
  if ((blob as File).name?.startsWith('broken')) brokenUrls.add(url)
  return url
})
globalThis.URL.revokeObjectURL = vi.fn()

// Mock Audio constructor for getAudioDuration
class MockAudio {
  src = ''
  duration = 0

  addEventListener(event: string, cb: () => void) {
    Promise.resolve().then(() => {
      if (event !== (brokenUrls.has(this.src) ? 'error' : 'loadedmetadata')) return
      this.duration = 120
      cb()
    })
  }
}
vi.stubGlobal('Audio', MockAudio)

const STORAGE_KEY = 'leerio_local_books'

function makeBook(id: string, trackCount = 2): LocalBook {
  const tracks = Array.from({ length: trackCount }, (_, i) => ({
    index: i,
    filename: `track${i}.mp3`,
    path: `${id}/${i}`,
    duration: 300,
  }))
  return {
    id,
    title: `Book ${id}`,
    author: 'Test Author',
    tracks,
    addedAt: '2025-01-01T00:00:00.000Z',
  }
}

describe('useLocalBooks', () => {
  let mockObjectStore: ReturnType<typeof createMockObjectStore>

  beforeEach(async () => {
    // Clear all state
    localStorage.clear()
    mockStore = new Map()
    idb.clearAll()
    brokenUrls.clear()
    uuidCounter = 0
    blobUrlCounter = 0
    vi.mocked(URL.createObjectURL).mockClear()
    vi.mocked(URL.revokeObjectURL).mockClear()

    mockObjectStore = setupIndexedDBMock()

    // Reset module-level singleton state (localBooks ref, dbPromise, activeBlobUrls)
    vi.resetModules()
  })

  async function getComposable() {
    const mod = await import('./useLocalBooks')
    return mod.useLocalBooks()
  }

  it('gives the audio of a chapter as it is stored', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([makeBook('lb:1')]))
    const blob = new Blob(['audio'])
    mockStore.set('lb:1/1', blob)
    const { getLocalAudio } = await getComposable()
    expect(await getLocalAudio('lb:1', 1)).toBe(blob)
    expect(await getLocalAudio('lb:1', 7)).toBeUndefined()
  })

  // --- loadMeta / init ---
  it('loads books from localStorage on init', async () => {
    const books = [makeBook('lb:1'), makeBook('lb:2')]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(books))

    const { localBooks } = await getComposable()
    expect(localBooks.value).toHaveLength(2)
    expect(localBooks.value[0]!.id).toBe('lb:1')
    expect(localBooks.value[1]!.id).toBe('lb:2')
  })

  it('a book of a restored backup gets its notes back once its files are added; a second copy is another book', async () => {
    const { addLocalBook } = await getComposable()
    const { useLocalData } = await import('./useLocalData')
    const { deviceBook } = await import('../utils/deviceBook')
    await useLocalData().rememberBook(deviceBook({ id: 'lb:old', title: 'Кобзар', author: 'Шевченко', tracks: [] }))
    const add = (title: string) => addLocalBook([new File([''], '1.mp3')], { title, author: 'Шевченко' })
    expect((await add('Катерина')).id).not.toBe('lb:old')
    expect((await add('Кобзар')).id).toBe('lb:old')
    expect((await add('Кобзар')).id).not.toBe('lb:old')
  })

  it('returns empty array when localStorage is empty', async () => {
    const { localBooks } = await getComposable()
    expect(localBooks.value).toEqual([])
  })

  it('returns empty array on corrupted localStorage', async () => {
    localStorage.setItem(STORAGE_KEY, '{not valid json!!!')

    const { localBooks } = await getComposable()
    expect(localBooks.value).toEqual([])
  })

  // --- getLocalBook ---
  it('getLocalBook finds book by id', async () => {
    const books = [makeBook('lb:a'), makeBook('lb:b')]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(books))

    const { getLocalBook } = await getComposable()
    const found = getLocalBook('lb:b')
    expect(found).toBeDefined()
    expect(found!.id).toBe('lb:b')
    expect(found!.title).toBe('Book lb:b')
  })

  it('a book that is sent again forgets the copy that is gone, and keeps the id of the new one', async () => {
    const book = { id: 'lb:1', title: 'A', author: '', tracks: [], addedAt: '' }
    localStorage.setItem('leerio_local_books', JSON.stringify([{ ...book, cloudId: 'ub:me:old' }]))
    vi.resetModules()
    const { useLocalBooks } = await import('./useLocalBooks')
    const { getLocalBook, markSent, linkToCloud } = useLocalBooks()
    markSent('lb:1', ['ub:me:namesake'])
    expect(getLocalBook('lb:1')).toEqual({ ...book, synced: true, namesakes: ['ub:me:namesake'] })
    linkToCloud('lb:1', 'ub:me:new')
    expect(getLocalBook('lb:1')).toMatchObject({ cloudId: 'ub:me:new' })
  })

  it('getLocalBook returns undefined for unknown id', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([makeBook('lb:x')]))

    const { getLocalBook } = await getComposable()
    expect(getLocalBook('lb:unknown')).toBeUndefined()
  })

  // --- totalSize ---
  it('totalSize computes from tracks duration', async () => {
    const books = [makeBook('lb:1', 2)] // 2 tracks, 300s each
    localStorage.setItem(STORAGE_KEY, JSON.stringify(books))

    const { totalSize } = await getComposable()
    // 2 tracks * 300 duration * 16000 = 9_600_000
    expect(totalSize()).toBe(9_600_000)
  })

  it('totalSize returns 0 with no books', async () => {
    const { totalSize } = await getComposable()
    expect(totalSize()).toBe(0)
  })

  it('totalSize sums across multiple books', async () => {
    const books = [makeBook('lb:1', 1), makeBook('lb:2', 3)]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(books))

    const { totalSize } = await getComposable()
    // book1: 1 * 300 * 16000 = 4_800_000
    // book2: 3 * 300 * 16000 = 14_400_000
    expect(totalSize()).toBe(19_200_000)
  })

  // --- addLocalBook ---
  it('addLocalBook stores book metadata and updates localStorage', async () => {
    const { addLocalBook, localBooks } = await getComposable()

    const file = new File(['audio-data'], 'chapter1.mp3', { type: 'audio/mpeg' })
    const book = await addLocalBook([file], { title: 'My Book', author: 'Me' })

    expect(book.id).toBe('lb:test-uuid-1')
    expect(book.title).toBe('My Book')
    expect(book.author).toBe('Me')
    expect(book.tracks).toHaveLength(1)
    expect(book.tracks[0]!.filename).toBe('chapter1.mp3')
    expect(book.tracks[0]!.index).toBe(0)
    expect(book.addedAt).toBeTruthy()

    // localStorage updated
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    expect(stored).toHaveLength(1)
    expect(stored[0].id).toBe('lb:test-uuid-1')

    // Ref updated
    expect(localBooks.value).toHaveLength(1)
  })

  it('addLocalBook stores blob in IDB', async () => {
    const { addLocalBook } = await getComposable()

    const file = new File(['data'], 'ch.mp3', { type: 'audio/mpeg' })
    await addLocalBook([file], { title: 'T', author: 'A' })

    expect(mockObjectStore.put).toHaveBeenCalledWith(file, 'lb:test-uuid-1/0')
  })

  it('addLocalBook preserves coverDataUrl', async () => {
    const { addLocalBook } = await getComposable()

    const file = new File(['d'], 'c.mp3', { type: 'audio/mpeg' })
    const book = await addLocalBook([file], {
      title: 'T',
      author: 'A',
      coverDataUrl: 'data:image/png;base64,abc',
    })

    expect(book.coverDataUrl).toBe('data:image/png;base64,abc')
  })

  // --- removeLocalBook ---
  it('removeLocalBook removes from localStorage and ref', async () => {
    const books = [makeBook('lb:keep'), makeBook('lb:remove')]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(books))

    const { removeLocalBook, localBooks } = await getComposable()
    await removeLocalBook('lb:remove')

    expect(localBooks.value).toHaveLength(1)
    expect(localBooks.value[0]!.id).toBe('lb:keep')

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    expect(stored).toHaveLength(1)
    expect(stored[0].id).toBe('lb:keep')
  })

  it('removeLocalBook deletes blobs with matching prefix from IDB', async () => {
    mockStore.set('lb:del/0', new Blob(['a']))
    mockStore.set('lb:del/1', new Blob(['b']))
    mockStore.set('lb:other/0', new Blob(['c']))

    localStorage.setItem(STORAGE_KEY, JSON.stringify([makeBook('lb:del'), makeBook('lb:other')]))

    const { removeLocalBook } = await getComposable()
    await removeLocalBook('lb:del')

    expect(mockObjectStore.delete).toHaveBeenCalledWith('lb:del/0')
    expect(mockObjectStore.delete).toHaveBeenCalledWith('lb:del/1')
    // 'lb:other/0' should not be deleted
    expect(mockStore.has('lb:other/0')).toBe(true)
  })

  // --- getLocalAudioUrl ---
  const storeBooks = (...books: LocalBook[]) => localStorage.setItem(STORAGE_KEY, JSON.stringify(books))

  it('getLocalAudioUrl returns blob URL when blob exists', async () => {
    const blob = new Blob(['audio'], { type: 'audio/mpeg' })
    mockStore.set('lb:book/0', blob)
    storeBooks(makeBook('lb:book'))

    const { getLocalAudioUrl } = await getComposable()
    const url = await getLocalAudioUrl('lb:book', 0)

    expect(url).toContain('blob:mock-url-')
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob)
  })

  it('getLocalAudioUrl returns null when blob not found', async () => {
    storeBooks(makeBook('lb:missing'))
    const { getLocalAudioUrl } = await getComposable()
    const url = await getLocalAudioUrl('lb:missing', 0)
    expect(url).toBeNull()
  })

  it('returns same URL for same track (cached)', async () => {
    mockStore.set('lb:book/0', new Blob(['a']))
    storeBooks(makeBook('lb:book'))

    const { getLocalAudioUrl } = await getComposable()

    const url1 = await getLocalAudioUrl('lb:book', 0)
    const url2 = await getLocalAudioUrl('lb:book', 0)

    expect(url1).toBe(url2)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('does not revoke other tracks URLs when getting new track', async () => {
    mockStore.set('lb:b/0', new Blob(['a']))
    mockStore.set('lb:b/1', new Blob(['b']))
    storeBooks(makeBook('lb:b'))

    const { getLocalAudioUrl } = await getComposable()

    await getLocalAudioUrl('lb:b', 0)
    await getLocalAudioUrl('lb:b', 1)

    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('revokeAudioUrls cleans up all URLs', async () => {
    mockStore.set('lb:b/0', new Blob(['a']))
    mockStore.set('lb:b/1', new Blob(['b']))
    storeBooks(makeBook('lb:b'))

    const { getLocalAudioUrl, revokeAudioUrls } = await getComposable()

    const url0 = await getLocalAudioUrl('lb:b', 0)
    const url1 = await getLocalAudioUrl('lb:b', 1)

    revokeAudioUrls()

    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url0)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url1)
  })

  it('revokeAudioUrls keeps specified keys', async () => {
    mockStore.set('lb:b/0', new Blob(['a']))
    mockStore.set('lb:b/1', new Blob(['b']))
    storeBooks(makeBook('lb:b'))

    const { getLocalAudioUrl, revokeAudioUrls } = await getComposable()

    const url0 = await getLocalAudioUrl('lb:b', 0)
    const url1 = await getLocalAudioUrl('lb:b', 1)

    revokeAudioUrls(new Set(['lb:b/0']))

    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url1)
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url0)
  })

  // --- what cannot be added ---
  it('refuses a file that does not play, naming it, and stores nothing', async () => {
    const { addLocalBook, localBooks } = await getComposable()
    const { saveErrorText } = await import('./useLocalBooks')
    const files = ['1.mp3', 'broken.mp3'].map((name) => new File(['x'], name))
    const error = await addLocalBook(files, { title: 'T', author: '' }).catch((e) => e)

    expect(saveErrorText(error, (key, params) => `${key} ${params.files}`, 'other')).toBe(
      'upload.errUnplayable broken.mp3',
    )
    expect(localBooks.value).toEqual([])
    expect(mockStore.size).toBe(0)
  })

  it('a full storage is named as such, and the library stays as it was', async () => {
    storeBooks(makeBook('lb:old'))
    const { addLocalBook, editLocalBook, localBooks } = await getComposable()
    const { saveErrorText } = await import('./useLocalBooks')
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      for (const attempt of [
        addLocalBook([new File(['x'], '1.mp3')], { title: 'T', author: '' }),
        editLocalBook('lb:old', 'New', '', { coverDataUrl: 'data:image/jpeg;base64,x' }),
      ]) {
        const error = await attempt.catch((e) => e)
        expect(saveErrorText(error, (key) => key, 'other')).toBe('upload.errStorageFull')
      }
      expect(localBooks.value).toEqual([makeBook('lb:old')])
      expect(mockStore.size).toBe(0)
    } finally {
      write.mockRestore()
    }
    expect(saveErrorText(new Error('Failed to execute'), (key) => key, 'other')).toBe('other')
  })

  // --- correcting a book ---
  describe('new order of chapters', () => {
    const PLACE = 'leerio_pos_lb:b'
    const place = { track_index: 0, position: 42, updated: '2026-01-01' }
    const reordered = [2, 0, 1].map((from) => ({ from, filename: `track${from}.mp3` }))
    const bookmark = { id: 1, track: 2, time: 7, note: '', ts: '' }

    async function setup() {
      for (const i of [0, 1, 2]) mockStore.set(`lb:b/${i}`, new File(['x'], `track${i}.mp3`))
      storeBooks(makeBook('lb:b', 3))
      localStorage.setItem(PLACE, JSON.stringify(place))
      const books = await getComposable()
      const data = (await import('./useLocalData')).useLocalData()
      await data.setPosition('lb:b', place)
      await idb.set('lb:b', [bookmark], idb.createStore('leerio-bookmarks'))
      const saved = async () => ({
        now: JSON.parse(localStorage.getItem(PLACE)!),
        stored: await data.getPosition('lb:b'),
        bookmarks: await data.getBookmarks('lb:b'),
      })
      const playing = async (index: number) => {
        vi.mocked(URL.createObjectURL).mockClear()
        await books.getLocalAudioUrl('lb:b', index)
        return (vi.mocked(URL.createObjectURL).mock.calls[0]![0] as File).name
      }
      return { ...books, saved, playing }
    }

    it('names, audio, the place and the bookmarks all stay with their file', async () => {
      const { editLocalBook, getLocalBook, saved, playing } = await setup()
      await editLocalBook('lb:b', 'New', 'Me', { chapters: reordered })

      const book = getLocalBook('lb:b')!
      expect(book).toMatchObject({ title: 'New', author: 'Me' })
      expect(book.tracks.map((t) => [t.index, t.filename])).toEqual([
        [0, 'track2.mp3'],
        [1, 'track0.mp3'],
        [2, 'track1.mp3'],
      ])
      expect(await playing(0)).toBe('track2.mp3')
      expect(await playing(1)).toBe('track0.mp3')
      const moved = { ...place, track_index: 1 }
      expect(await saved()).toEqual({ now: moved, stored: moved, bookmarks: [{ ...bookmark, track: 0 }] })
    })

    it('a removed chapter goes with its bookmarks and audio; a place in it moves to the next one', async () => {
      const { editLocalBook, getLocalBook, saved } = await setup()
      const left = [
        { from: 1, filename: 'track1.mp3' },
        { from: 2, filename: 'track2.mp3' },
      ]
      await editLocalBook('lb:b', 'B', '', { chapters: left })
      const next = { ...place, track_index: 0, position: 0 }
      expect(await saved()).toEqual({ now: next, stored: next, bookmarks: [{ ...bookmark, track: 1 }] })
      expect([...mockStore.keys()]).toEqual(['lb:b/1', 'lb:b/2'])

      await editLocalBook('lb:b', 'B', '', { chapters: [{ from: 0, filename: 'track1.mp3' }] })
      expect((await saved()).bookmarks).toEqual([])
      expect(getLocalBook('lb:b')!.tracks).toHaveLength(1)
    })

    it('an added chapter plays from its own file, and a finished book goes on', async () => {
      const { editLocalBook, getLocalBook, playing, saved } = await setup()
      const end = { ...place, track_index: 2, finished: true }
      localStorage.setItem(PLACE, JSON.stringify(end))
      const chapters = [...makeBook('lb:b', 3).tracks.map(({ filename }, from) => ({ from, filename }))]
      const file = new File(['x'], 'new.mp3')
      await editLocalBook('lb:b', 'B', '', { chapters: [...chapters, { file, filename: 'Епілог.mp3' }] })
      expect(getLocalBook('lb:b')!.tracks[3]).toMatchObject({ index: 3, filename: 'Епілог.mp3', duration: 120 })
      expect(await playing(3)).toBe('new.mp3')
      expect((await saved()).now).toMatchObject({ track_index: 2, finished: false })
    })

    it('a file that does not play is refused, and nothing changes', async () => {
      const { editLocalBook, getLocalBook } = await setup()
      const chapters = [
        { from: 0, filename: 'track0.mp3' },
        { file: new File(['x'], 'broken.mp3'), filename: 'broken.mp3' },
      ]
      await expect(editLocalBook('lb:b', 'B', '', { chapters })).rejects.toThrow('broken.mp3')
      expect(getLocalBook('lb:b')!.tracks).toHaveLength(3)
      expect(mockStore.size).toBe(3)
    })

    it('a failed write leaves the order, the place and the bookmarks as they were', async () => {
      const { editLocalBook, getLocalBook, saved } = await setup()
      const setItem = localStorage.setItem.bind(localStorage)
      const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        if (key === STORAGE_KEY) throw new DOMException('full', 'QuotaExceededError')
        setItem(key, value)
      })
      try {
        await expect(editLocalBook('lb:b', 'New', 'Me', { chapters: reordered })).rejects.toThrow()
      } finally {
        write.mockRestore()
      }
      expect(getLocalBook('lb:b')).toEqual(makeBook('lb:b', 3))
      expect(await saved()).toEqual({ now: place, stored: place, bookmarks: [bookmark] })
    })
  })

  it('changes the cover, and an empty one takes it away', async () => {
    storeBooks(makeBook('lb:b'))
    const { editLocalBook, getLocalBook } = await getComposable()
    await editLocalBook('lb:b', 'B', '', { coverDataUrl: 'data:image/jpeg;base64,x' })
    expect(getLocalBook('lb:b')!.coverDataUrl).toBe('data:image/jpeg;base64,x')
    await editLocalBook('lb:b', 'B', '')
    expect(getLocalBook('lb:b')!.coverDataUrl).toBe('data:image/jpeg;base64,x')
    await editLocalBook('lb:b', 'B', '', { coverDataUrl: '' })
    expect(getLocalBook('lb:b')!.coverDataUrl).toBeUndefined()
  })
})
