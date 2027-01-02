/** Books and chapters are switched in any order, by any button, while files and the server answer late */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaElementFake } from '../test/mediaElement'
import type { Book, PlaybackPosition } from '../types'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
const wait = vi.hoisted(() => ({ ms: (): number => 0 }))
const late = <T>(value: T) => new Promise<T>((done) => setTimeout(() => done(value), wait.ms()))
const server = vi.hoisted(() => ({ places: new Map<string, unknown>() }))
const gone = vi.hoisted(() => new Set<string>())
const sayError = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({
  apiUrl: (path: string) => path,
  api: {
    getBookTracks: vi.fn(async (id: string) => late({ tracks: chapters(id) })),
    getPlaybackPosition: vi.fn(async (id: string) => late(server.places.get(id) ?? { updated: null })),
    setPlaybackPosition: vi.fn(async (_id: string, place: PlaybackPosition) =>
      late({ ...place, updated: new Date().toISOString(), former: place.former ?? null }),
    ),
    startSession: async () => {},
    stopSession: async () => {},
  },
  audioUrl: (id: string, index: number) => `http://server/${id}/${index}`,
  serverBookCover: () => '',
  coverUrl: () => '',
  userBookCoverUrl: () => '',
}))
vi.mock('./useAuth', () => ({ useAuth: () => ({ isLoggedIn: { value: true }, user: { value: { user_id: 'me' } } }) }))
vi.mock('./useToast', () => ({ useToast: () => ({ add: vi.fn(), remove: vi.fn(), error: sayError }) }))
vi.mock('./useRecords', () => ({
  syncRecords: vi.fn(),
  recordsChanged: vi.fn(),
  useRecords: () => ({ saveBookRecord: vi.fn(async () => {}) }),
}))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { ExternalStorage: 'EXTERNAL_STORAGE' },
  Filesystem: {
    getUri: async ({ path }: { path: string }) => {
      if (gone.has(path)) throw new Error('ENOENT')
      return late({ uri: `file:///${path}` })
    },
  },
}))
vi.stubGlobal('MediaMetadata', class {})
vi.stubGlobal('fetch', async () => late(new Response('', { status: 404 })))

const COUNT = 5
const LENGTH = 60
const names = (id: string) => [...Array(COUNT).keys()].map((i) => `${id.replace(/^fs:/, '')} ${i + 1}.mp3`)
const pathOf = (id: string, name: string) => `Audiobooks/${id.slice(3)}/${name}`
function chapters(id: string) {
  return names(id).map((filename, index) => ({ index, filename, path: pathOf(id, filename), duration: LENGTH }))
}
const shelf = ['fs:А', 'fs:Б', '7', 'fs:Без главы']
const MISSING = shelf[3]!
/** The last chapter of it is on another phone only */
const FAR = { track_index: 4, position: 33 }
localStorage.setItem(
  'leerio_fs_books',
  JSON.stringify(
    Object.fromEntries(
      shelf
        .filter((id) => id.startsWith('fs:'))
        .map((id) => [
          id,
          {
            id,
            title: id,
            author: '',
            folderPath: `Audiobooks/${id.slice(3)}`,
            tracks: chapters(id).slice(0, id === MISSING ? 3 : COUNT),
            sizeBytes: 0,
            addedAt: '',
          },
        ]),
    ),
  ),
)
const bookOf = (id: string) => ({ id, title: id, author: '', tags: [] }) as unknown as Book

const sound = new MediaElementFake()
vi.stubGlobal('Audio', function () {
  return sound
})
const buttons: Record<string, (details: object) => void> = {}
Object.defineProperty(navigator, 'mediaSession', {
  configurable: true,
  value: {
    setActionHandler: (name: string, run: () => void) => (buttons[name] = run),
    setPositionState: () => {},
  },
})

const { usePlayer } = await import('./usePlayer')
const player = usePlayer()
const KEY = 'leerio_pos_'
const placeOf = (id: string) => JSON.parse(localStorage.getItem(KEY + id)!) as PlaybackPosition
/** What the element has: the book, the chapter and the time */
function sounding() {
  for (const id of shelf) {
    const index = chapters(id).findIndex(
      ({ path }, i) => sound.src.endsWith(path) || sound.src === `http://server/${id}/${i}`,
    )
    if (index >= 0) return { id, index, time: sound.currentTime }
  }
  return undefined
}
const keep = (id: string, track_index: number, position: number, filename = names(id)[track_index]) =>
  localStorage.setItem(
    KEY + id,
    JSON.stringify({ track_index, position, filename, updated: '2026-12-20T10:00:00Z', by: 'me' }),
  )
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const hide = () => window.dispatchEvent(new Event('beforeunload'))

beforeEach(() => {
  vi.useFakeTimers()
  sound.destroy()
  Object.assign(sound, { clock: setInterval(() => (sound as unknown as { tick: () => void }).tick(), 250) })
  const disk = (globalThis as { __idbMemory?: Map<string, Map<unknown, unknown>> }).__idbMemory
  disk?.forEach((store) => store.clear())
  wait.ms = () => 50
  sound.delay = () => 20
  shelf.forEach((id, i) => keep(id, i === 3 ? FAR.track_index : 2, i === 3 ? FAR.position : 20 + i))
})
afterEach(async () => {
  player.closePlayer()
  await pass(10_000)
  vi.useRealTimers()
})

describe('while a book opens', () => {
  const open = async (id: string) => {
    void player.loadBook(bookOf(id))
    await pass(3000)
  }

  it('its chapter is not here: Play on the headset does not bring the book before back', async () => {
    await open('fs:А')
    void player.loadBook(bookOf(MISSING))
    for (const press of [buttons.play!, buttons.seekforward!, buttons.play!, buttons.previoustrack!, buttons.play!]) {
      press({ seekOffset: 30 })
      await pass(20)
      expect(sound.paused).toBe(true)
    }
    await pass(5000)
    for (const press of [buttons.seekforward!, buttons.previoustrack!, buttons.play!]) press({ seekOffset: 30 })
    await pass(5000)
    expect([sound.paused, player.currentBook.value?.id, player.chapterMissing.value]).toEqual([
      true,
      MISSING,
      'Без главы 5',
    ])
    expect(placeOf(MISSING)).toMatchObject({ ...FAR, updated: '2026-12-20T10:00:00Z' })
  })

  it('the one that plays is opened again: it goes on from where it was', async () => {
    await open('fs:А')
    void player.loadBook(bookOf('fs:А'))
    await pass(20)
    hide()
    expect(placeOf('fs:А').track_index).toBe(2)
    await pass(3000)
    expect([player.currentTrackIndex.value, sound.currentTime > 20]).toEqual([2, true])
  })

  it('a chapter chosen meanwhile is the one that plays', async () => {
    void player.loadBook(bookOf('fs:А'))
    player.jumpTo(1)
    await pass(3000)
    expect([player.currentTrackIndex.value, sounding()?.index, sound.paused]).toEqual([1, 1, false])
  })

  it('its file does not open: said once, and Play tries again', async () => {
    await open('fs:А')
    const { path } = chapters('fs:Б')[2]!
    gone.add(path)
    void player.loadBook(bookOf('fs:Б'), undefined, true, 0, false)
    player.closeFullscreen()
    await pass(3000)
    expect([player.audioError.value, sound.paused, sayError.mock.calls.length]).toEqual([true, true, 1])
    gone.clear()
    buttons.play!({})
    await pass(3000)
    expect([sounding()?.id, sound.paused, player.currentTrackIndex.value]).toEqual(['fs:Б', false, 2])
    expect(sound.currentTime).toBeGreaterThan(21)
  })

  it('Pause and Play pressed meanwhile are heard', async () => {
    void player.loadBook(bookOf('fs:А'))
    await pass(20)
    buttons.pause!({})
    await pass(3000)
    expect(sound.paused).toBe(true)
    void player.loadBook(bookOf('fs:Б'), undefined, false)
    buttons.play!({})
    await pass(3000)
    expect([sounding()?.id, sound.paused]).toEqual(['fs:Б', false])
  })

  it('a book heard to its end starts over when Play is pressed meanwhile', async () => {
    keep('fs:А', COUNT - 1, LENGTH)
    localStorage.setItem(KEY + 'fs:А', JSON.stringify({ ...placeOf('fs:А'), finished: true }))
    void player.loadBook(bookOf('fs:А'), undefined, false)
    await pass(20)
    buttons.play!({})
    await pass(3000)
    expect([sounding()?.index, sound.paused, player.bookFinished.value]).toEqual([0, false, false])
  })

  it('at the end of a chapter, Play and Pause pressed before the sound has loaded are heard', async () => {
    wait.ms = () => 0
    sound.delay = () => 500
    const openAtEnd = async (isPlayed: boolean) => {
      keep('fs:А', 1, LENGTH - 0.2)
      void player.loadBook(bookOf('fs:А'), undefined, isPlayed)
      await pass(200)
    }
    await openAtEnd(false)
    buttons.play!({})
    await pass(3000)
    expect([sounding()?.index, sound.paused]).toEqual([2, false])
    player.closePlayer()
    await openAtEnd(true)
    buttons.pause!({})
    await pass(3000)
    expect([player.currentTrackIndex.value, sound.paused]).toEqual([2, true])
  })
})

describe('any order of switching', () => {
  it.each([...Array(40).keys()])('seed %i', async (seed) => {
    let state = seed * 7919 + 1
    const random = (n: number) => {
      state = (state * 48271) % 2147483647
      return state % n
    }
    wait.ms = () => [0, 5, 50, 400, 1200][random(5)]!
    sound.delay = () => [0, 20, 300, 900][random(4)]!
    const log: string[] = []
    const fail = (what: string) => {
      throw new Error(`${what}\n${log.slice(-25).join('\n')}`)
    }
    const chosen: { id: string; index: number; time: number }[] = []
    /** The places that may be written: where the sound is, a chapter beside it, or what was chosen */
    let problem = ''
    const before = new Map(shelf.map((id) => [id, placeOf(id)]))
    const check = () => {
      for (const id of shelf) {
        const place = placeOf(id)
        const was = before.get(id)!
        before.set(id, place)
        const { track_index: index, position } = place
        if (was.track_index === index && was.position === position) continue
        const now = sounding() ?? last ?? ({ src: sound.src } as never)
        if (id === MISSING && !index && !position && place.former) continue
        const isHere = last?.id === id && last.index === index && Math.abs(last.time - position) <= 2.5
        const isNow = now?.id === id && now.index === index && Math.abs(now.time - position) <= 2.5
        const isBeside = last?.id === id && Math.abs(last.index - index) === 1
        const isChosen = chosen
          .slice(-8)
          .some((c) => c.id === id && c.index === index && Math.abs(c.time - position) <= 2)
        if (!isHere && !isNow && !isBeside && !isChosen) {
          problem ||= `${id}: ${was.track_index}/${was.position} -> ${index}/${position}, sound ${JSON.stringify(now)}`
        }
        if (id === MISSING && index !== FAR.track_index && place.former?.position !== FAR.position) {
          problem ||= `${id}: the place is lost`
        }
        if (place.filename && place.filename !== names(id)[index]) problem ||= `${id} ${index}: ${place.filename}`
      }
    }
    let last: ReturnType<typeof sounding>
    const step = async (ms: number) => {
      for (let t = 0; t < ms; t += 25) {
        await pass(25)
        check()
        const now = sounding()
        if (now && !sound.paused) {
          const shown = [player.currentBook.value?.id, player.currentTrackIndex.value]
          if (shown[0] !== now.id || shown[1] !== now.index) problem ||= `sounds ${now.id} ${now.index}, shown ${shown}`
        }
        last = now ?? last
        if (problem) fail(problem)
      }
    }
    for (let i = 0; i < 40; i++) {
      const id = shelf[random(4)]!
      const index = random(3)
      const isShown = last && last.id === player.currentBook.value?.id
      const beside = (way: number, button: string) => {
        const open = player.currentBook.value?.id
        if (open) chosen.push({ id: open, index: player.currentTrackIndex.value + way, time: 0 })
        buttons[button]?.({})
      }
      const skip = (seconds: number) => {
        const open = player.currentBook.value?.id
        const time = player.currentTrackIndex.value * LENGTH + player.currentTime.value + seconds
        if (open) chosen.push({ id: open, index: Math.floor(time / LENGTH), time: time % LENGTH })
        buttons[seconds > 0 ? 'seekforward' : 'seekbackward']?.({ seekOffset: Math.abs(seconds) })
      }
      const seek = (seekTime: number) => {
        if (isShown) chosen.push({ id: last!.id, index: player.currentTrackIndex.value, time: seekTime })
        buttons.seekto?.({ seekTime })
      }
      const acts: [string, () => unknown][] = [
        [`open ${id}`, () => player.loadBook(bookOf(id))],
        [`open ${id}`, () => player.loadBook(bookOf(id))],
        [`open ${id} quietly`, () => player.loadBook(bookOf(id), undefined, false)],
        [`open ${id} at ${index}`, () => (chosen.push({ id, index, time: 0 }), player.loadBook(bookOf(id), index))],
        ['play', () => buttons.play?.({})],
        ['play', () => buttons.play?.({})],
        ['pause', () => buttons.pause?.({})],
        ['next', () => beside(1, 'nexttrack')],
        ['previous', () => beside(-1, 'previoustrack')],
        ['+30', () => skip(30)],
        ['-15', () => skip(-15)],
        ['toggle', () => player.togglePlay()],
        ['hide', hide],
        ['end of chapter', () => player.setSleepTimer(-1)],
        ['to the end', () => seek(LENGTH - 0.3)],
        ['seek 40', () => seek(40)],
        [
          `jump ${index}`,
          () => {
            const open = player.currentBook.value?.id
            if (open && index < player.tracks.value.length) chosen.push({ id: open, index, time: 0 })
            player.jumpTo(index)
          },
        ],
        ['close', () => player.closePlayer()],
      ]
      const [name, act] = acts[random(acts.length)]!
      const ms = [0, 0, 30, 100, 500, 1500, 4000][random(7)]!
      log.push(`${name}, then ${ms} ms`)
      void act()
      check()
      if (problem) fail(problem)
      await step(ms)
    }
    // Whatever came before, a book opens at its place with one press
    for (const id of shelf) {
      player.closePlayer()
      const { track_index, position, finished } = placeOf(id)
      log.push(`at last ${id} at ${track_index}/${position}`)
      void player.loadBook(bookOf(id))
      await step(6000)
      const shown = [player.currentTrackIndex.value, sound.paused, player.chapterMissing.value !== '']
      const isAtEnd = finished || position > LENGTH - 9
      if (isAtEnd) continue
      const expected = track_index < player.tracks.value.length ? [track_index, false, false] : [-1, true, true]
      if (String(shown) !== String(expected)) fail(`${shown} in place of ${expected}`)
      const time = sound.currentTime - position
      if (!sound.paused && (time < 0 || time > 6.5)) fail(`starts at ${sound.currentTime}`)
    }
  })
})
