import { expect, it } from 'vitest'
import { isAbsentBook, movedBooks, type KnownBook } from './bookNumbers'

const book = (id: string, category: string, folder: string, key?: string) =>
  ({ id, category, folder, key, title: folder, author: '' }) as KnownBook
const moved = (...of: Parameters<typeof movedBooks>) => Object.fromEntries(movedBooks(...of))

it('put into another category on the server, a book met by an earlier version stays the same', () => {
  expect(moved([book('1', 'books', 'А')], [book('1', 'Проза', 'А', 'a')])).toEqual({})
})

it('a book of an earlier version, whose category was not kept, is found by its folder, if that is the only one', () => {
  const kept = [book('was:А', '', 'А')]
  expect(moved(kept, [book('7', 'Проза', 'А', 'a')])).toEqual({ 'was:А': '7' })
  expect(moved(kept, [book('7', 'Проза', 'А', 'a'), book('8', 'Поезія', 'А', 'b')])).toEqual({})
})

it('of two that look the same each waits under its own name, in whatever order they are asked about', () => {
  const [one, two] = [book('1', 'Проза', 'А'), book('2', 'Проза', 'А')]
  const names = moved([one, two], [], true)
  expect(new Set(Object.values(names)).size).toBe(2)
  expect(moved([two, one], [], true)).toEqual(names)
})

it('whatever is known and whatever comes: once is enough, and no two books become one', () => {
  let seed = 7
  const roll = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n)
  const places = ['Проза', 'Поезія'].flatMap((c) =>
    ['А', 'Б'].flatMap((f) => [1, 2].map((n) => [c, f, `${c}${f}${n}`])),
  )
  /** Some of the books under any numbers; `keys` — how many of ten have a key */
  const some = (keys: number) => {
    const free = Array.from({ length: 9 }, (_, i) => String(i + 1))
    const chosen = places.filter(() => roll(2))
    return chosen.map(([c, f, key]) => ({
      ...book(free.splice(roll(free.length), 1)[0]!, c!, f!, roll(10) < keys ? key : undefined),
      place: key!,
    }))
  }
  for (let round = 0; round < 3000; round++) {
    const wholly = roll(2) > 0
    let known = some(wholly ? 10 : roll(10))
    for (let step = 0; step < 4; step++) {
      const catalog = some(10)
      const next = movedBooks(known, catalog, wholly || roll(2) > 0)
      const say = JSON.stringify({ round, known, catalog, next: [...next] })
      const now = known.map((one) => ({ ...one, id: next.get(one.id) ?? one.id }))
      for (const a of now) {
        if (wholly) expect(a.place, say).toBe(catalog.find(({ id }) => id === a.id)?.place ?? a.place)
        for (const b of now) if (a.key && b.key && a.id === b.id) expect(a.key, say).toBe(b.key)
        for (const b of now) if (a !== b && isAbsentBook(a.id) && a.id === b.id) expect(a.key, say).toBeTruthy()
      }
      known = [...new Map([...now, ...catalog].map((one) => [one.id, one])).values()]
      expect([...movedBooks(known, catalog)], say).toEqual([])
    }
  }
})
