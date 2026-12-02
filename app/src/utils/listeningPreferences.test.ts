import { beforeEach, describe, expect, it } from 'vitest'
import { bookRate, rewindAfterPause, saveBookRate } from './listeningPreferences'

beforeEach(() => localStorage.clear())

describe('independent listening preferences', () => {
  it('keeps the default and each book speed separate', () => {
    saveBookRate(undefined, 1.25)
    saveBookRate('book:a', 1.75)
    expect(bookRate('book:a')).toBe(1.75)
    expect(bookRate('book:b')).toBe(1.25)
    expect(bookRate()).toBe(1.25)
    saveBookRate(undefined, 1.5)
    expect(bookRate('book:a')).toBe(1.75)
    expect(bookRate('book:b')).toBe(1.5)
  })

  it('rejects invalid stored rates', () => {
    saveBookRate(undefined, 1.25)
    saveBookRate('a', Infinity)
    saveBookRate('a', 0)
    expect(bookRate('a')).toBe(1.25)
  })

  it('uses bounded rewind amounts only after a long pause', () => {
    expect(rewindAfterPause(-1)).toBe(0)
    expect(rewindAfterPause(59_999)).toBe(0)
    expect(rewindAfterPause(60_000)).toBe(3)
    expect(rewindAfterPause(300_000)).toBe(8)
    expect(rewindAfterPause(1_800_000)).toBe(15)
    expect(rewindAfterPause(Infinity)).toBe(0)
  })
})
