import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import i18n from '../i18n'
import type { NarrationStatus } from '../composables/useNarration'

const native = vi.hoisted(() => ({
  status: { state: 'idle' } as NarrationStatus,
  listeners: {} as Record<string, (status: NarrationStatus) => void>,
  resume: vi.fn(async () => {}),
  clearStatus: vi.fn(async () => {}),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => false },
  registerPlugin: (name: string) =>
    name === 'DocumentText'
      ? { available: async () => ({ pdf: false }) }
      : {
          addListener: async (event: string, cb: (status: NarrationStatus) => void) => {
            native.listeners[event] = cb
          },
          getVoices: async () => ({ voices: [], defaultEngine: '' }),
          stopPreview: async () => {},
          getStatus: async () => native.status,
          resume: native.resume,
          clearStatus: native.clearStatus,
        },
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn(), push: vi.fn() }) }))
vi.mock('../composables/usePlayer', () => ({ usePlayer: () => ({ loadBook: vi.fn() }) }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))

const { useNarration } = await import('../composables/useNarration')
const { useFileScanner } = await import('../composables/useFileScanner')
const NarrateView = (await import('./NarrateView.vue')).default

const dir = 'Audiobooks/Шевченко - Кобзар'
const stopped: NarrationStatus = {
  state: 'error',
  error: 'interrupted',
  dir,
  title: 'Кобзар',
  author: 'Шевченко',
  total: 3,
  current: 1,
  files: [{ index: 0, title: 'Думка', path: `${dir}/01 Думка.m4a`, durationMs: 60_000, size: 10 }],
  resumeAvailable: true,
}
const bookId = 'fs:Шевченко - Кобзар'

enableAutoUnmount(afterEach)

/** The app was closed in between: what is known comes from the phone */
async function openAgain() {
  const narration = useNarration()
  await narration.sync()
  const w = mount(NarrateView, {
    global: { plugins: [i18n], stubs: { PaywallModal: true }, directives: { ripple: {} } },
  })
  await flushPromises()
  const button = (label: string) => w.findAll('button').find((b) => b.text() === label)
  return { w, button, narration }
}

describe('a narration that stopped', () => {
  const ask = vi.fn(() => true)

  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    i18n.global.locale.value = 'ru'
    native.status = { ...stopped }
    native.clearStatus.mockResolvedValue(undefined)
    useFileScanner().fsBooks.value = {}
    useNarration().status.value = { state: 'idle' }
    ask.mockReturnValue(true)
    vi.stubGlobal('confirm', ask)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is named, and goes on from the chapter it stopped at', async () => {
    const { w, button, narration } = await openAgain()
    expect(w.text()).toContain('Кобзар')
    expect(w.text()).toContain('Сохранено глав: 1')
    await button('Продолжить озвучку')!.trigger('click')
    await flushPromises()
    expect(native.resume).toHaveBeenCalledTimes(1)
    expect(narration.status.value.state).toBe('running')
  })

  it('is given up only after a question; its finished chapters stay a book', async () => {
    const { w, button } = await openAgain()
    ask.mockReturnValue(false)
    await button('Прекратить озвучку')!.trigger('click')
    await flushPromises()
    expect(native.clearStatus).not.toHaveBeenCalled()
    expect(button('Продолжить озвучку')).toBeDefined()

    ask.mockReturnValue(true)
    await button('Прекратить озвучку')!.trigger('click')
    await flushPromises()
    expect(native.clearStatus).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('Выбрать файл')
    expect(useFileScanner().fsBooks.value[bookId]?.tracks).toHaveLength(1)
  })

  it('leaves the book as the listener has corrected it, and adds the chapters that are new', async () => {
    const { narration } = await openAgain()
    const { fsBooks, editFsBook, recordDuration } = useFileScanner()
    const { addedAt } = fsBooks.value[bookId]!
    editFsBook(bookId, 'Кобзар. Вибране', 'Т. Шевченко', { chapters: [{ filename: 'Дума', from: 0 }] })
    recordDuration(bookId, 0, stopped.files![0]!.path, 61.5)
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] })
    await narration.sync()
    const second = { index: 1, title: 'Сон', path: `${dir}/02 Сон.m4a`, durationMs: 30_000, size: 10 }
    native.listeners.chapterDone!({ ...stopped, state: 'running', files: [...stopped.files!, second] })
    vi.useRealTimers()
    expect(fsBooks.value[bookId]).toMatchObject({ title: 'Кобзар. Вибране', author: 'Т. Шевченко', addedAt })
    expect(fsBooks.value[bookId]!.tracks).toMatchObject([
      { index: 0, filename: 'Дума', duration: 61.5 },
      { index: 1, filename: '02 Сон.m4a', duration: 30 },
    ])
  })

  it('stays when the phone could not let it go', async () => {
    native.clearStatus.mockRejectedValueOnce(new Error('busy'))
    const { button } = await openAgain()
    await button('Прекратить озвучку')!.trigger('click')
    await flushPromises()
    expect(toast.error).toHaveBeenCalled()
    expect(button('Продолжить озвучку')).toBeDefined()
  })

  it('another book does not push it out without an answer', async () => {
    const { w, button, narration } = await openAgain()
    ask.mockReturnValue(false)
    narration.pickedFile.value = new File(['Текст'], 'book.txt')
    await flushPromises()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(native.clearStatus).not.toHaveBeenCalled()
    expect(button('Продолжить озвучку')).toBeDefined()

    ask.mockReturnValue(true)
    narration.pickedFile.value = new File(['Садок вишневий коло хати'], 'book.txt')
    await vi.waitFor(() => expect(w.find('input[type="text"]').exists()).toBe(true))
    expect(native.clearStatus).toHaveBeenCalledTimes(1)
  })
})
