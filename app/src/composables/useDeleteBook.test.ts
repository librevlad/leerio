import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import type { FsBookMeta } from '../types'

const disk = await vi.hoisted(async () => (await import('../test/disk')).fakeDisk())
const narration = vi.hoisted(() => ({ status: { state: 'idle' } as Record<string, unknown>, clearStatus: vi.fn() }))
vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: disk.Filesystem,
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE', Data: 'DATA' },
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => false },
  registerPlugin: () => ({ getStatus: async () => narration.status, clearStatus: narration.clearStatus }),
}))
vi.mock('../api', () => ({ apiUrl: (path: string) => path, api: {} }))
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false), user: ref(null) }) }))
vi.mock('./usePlayer', () => ({
  forgetPlaceElsewhere: async () => {},
  usePlayer: () => ({ currentBook: ref(null), closePlayer: vi.fn() }),
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('./useToast', () => ({ useToast: () => toast }))

const { useDeleteBook } = await import('./useDeleteBook')
const { useFileScanner } = await import('./useFileScanner')

const id = 'fs:Кобзар'
const folderPath = 'Audiobooks/Кобзар'
const scanner = useFileScanner()
const ask = vi.fn((_question: string) => true)

/** The first `written` of two chapters are Leerio's */
function add(written: number) {
  const tracks = [1, 2].map((n) => {
    const path = `${folderPath}/0${n}.mp3`
    disk.files.set(path, { size: n, mtime: 1000 })
    const mark = n <= written ? { written: { size: n, modified: 1000 } } : {}
    return { index: n - 1, filename: `0${n}.mp3`, path, duration: 0, ...mark }
  })
  const book: FsBookMeta = {
    id,
    title: 'Кобзар',
    author: '',
    folderPath,
    tracks,
    sizeBytes: 3,
    synced: false,
    addedAt: '',
  }
  scanner.addFsBooks([book])
}

async function remove() {
  let deleteBook!: ReturnType<typeof useDeleteBook>['deleteBook']
  mount(
    {
      setup() {
        deleteBook = useDeleteBook().deleteBook
        return () => null
      },
    },
    { global: { plugins: [i18n] } },
  )
  return deleteBook({ id, title: 'Кобзар' })
}

beforeEach(() => {
  localStorage.clear()
  disk.clear()
  scanner.fsBooks.value = {}
  narration.status = { state: 'idle' }
  vi.clearAllMocks()
  ask.mockReset().mockReturnValue(true)
  vi.stubGlobal('confirm', ask)
  i18n.global.locale.value = 'ru'
})

describe('deleting a book of a folder', () => {
  it('Leerio wrote its files: they go too, and the question says so', async () => {
    add(2)
    expect(await remove()).toBe(true)
    expect(ask.mock.calls).toEqual([
      ['Удалить «Кобзар» вместе с файлами на устройстве? Прогресс, закладки и заметки тоже удалятся'],
    ])
    expect(disk.files.size).toBe(0)
    expect(scanner.fsBooks.value).toEqual({})
    expect(toast.success).toHaveBeenCalledWith('Книга удалена')
  })

  it('some of the files are the listener’s own: those stay', async () => {
    add(1)
    await remove()
    expect(ask.mock.calls[0]![0]).toBe(
      'Удалить «Кобзар»? Файлы Leerio (1 из 2), прогресс, закладки и заметки удалятся, ваши файлы останутся',
    )
    expect([...disk.files.keys()]).toEqual([`${folderPath}/02.mp3`])
  })

  it('a book of the listener’s own folder, or of before the marks, leaves every file', async () => {
    add(0)
    await remove()
    expect(ask.mock.calls[0]![0]).toContain('файлы останутся на устройстве')
    expect(disk.files.size).toBe(2)
    expect(scanner.fsBooks.value).toEqual({})
    expect(toast.success).toHaveBeenCalledWith('Убрано из библиотеки')
  })

  it('"Cancel" touches nothing', async () => {
    add(2)
    ask.mockReturnValue(false)
    expect(await remove()).toBe(false)
    expect(disk.files.size).toBe(2)
    expect(scanner.fsBooks.value[id]).toBeDefined()
  })

  it.each([false, true])('Android keeps the files: the book leaves only on a second yes (%s)', async (yes) => {
    add(2)
    disk.foreign.add(`${folderPath}/01.mp3`)
    ask.mockReturnValueOnce(true).mockReturnValueOnce(yes)
    expect(await remove()).toBe(yes)
    expect(ask.mock.calls[1]![0]).toBe('Android не дал удалить файлы «Кобзар». Убрать книгу только из библиотеки?')
    expect(!scanner.fsBooks.value[id]).toBe(yes)
    expect(disk.files.size).toBe(2)
    expect(toast.success.mock.calls).toEqual(yes ? [['Убрано из библиотеки']] : [])
  })

  it('a book being narrated is not deleted from under the narration', async () => {
    add(2)
    narration.status = { state: 'running', dir: folderPath }
    expect(await remove()).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(disk.files.size).toBe(2)
    expect(toast.error).toHaveBeenCalledWith('Книга озвучивается. Сначала приостановите озвучку.')
  })

  it('a stopped narration goes with its book, one of another book stays', async () => {
    add(2)
    narration.status = { state: 'error', dir: 'Audiobooks/Інша' }
    await remove()
    expect(narration.clearStatus).not.toHaveBeenCalled()
    add(2)
    narration.status = { state: 'error', dir: folderPath }
    await remove()
    expect(narration.clearStatus).toHaveBeenCalledTimes(1)
  })
})

describe('the mark of a written file', () => {
  it('stays through a correction, a new look at the folder and a backup', async () => {
    add(2)
    scanner.editFsBook(id, 'Нова назва', 'Шевченко', {
      chapters: [0, 1].map((from) => ({ from, filename: `Розділ ${from}.mp3` })),
    })
    const unmarked = scanner.fsBooks.value[id]!.tracks.map(({ written: _, ...track }) => track)
    scanner.addFsBooks([{ ...scanner.fsBooks.value[id]!, tracks: unmarked }])
    const marks = () => scanner.fsBooks.value[id]!.tracks.map((track) => track.written)
    expect(marks()).toEqual([1, 2].map((size) => ({ size, modified: 1000 })))

    const { createBackup, restoreBackup } = await import('../utils/backup')
    const json = await createBackup()
    localStorage.clear()
    await restoreBackup(json)
    scanner.fsBooks.value = JSON.parse(localStorage.getItem('leerio_fs_books')!)
    expect(marks()).toEqual([1, 2].map((size) => ({ size, modified: 1000 })))
  })
})
