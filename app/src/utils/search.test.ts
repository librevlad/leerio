import { expect, it } from 'vitest'
import { matchesQuery } from './search'

it.each([
  ['', true],
  ['   ', true],
  ['  мир ', true],
  ['ТОЛСТОЙ мир', true],
  ['толстой чехов', false],
])('"%s" → %s', (query, found) => {
  expect(matchesQuery(query, 'Война и мир', 'Лев Толстой', undefined)).toBe(found)
})
