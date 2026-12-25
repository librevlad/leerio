import { describe, expect, it } from 'vitest'
import { mergeList, mergeText, mergeValue } from './merge'

describe('mergeText', () => {
  it.each([
    ['changed here', { base: 'a', mine: 'b', theirs: 'a' }, 'b'],
    ['changed there', { base: 'a', mine: 'a', theirs: 'b' }, 'b'],
    ['changed on both sides: both stay', { base: 'a', mine: 'mine', theirs: 'yours' }, 'yours\n\nmine'],
    ['put together before: not again', { mine: 'yours\n\nmine', theirs: 'yours' }, 'yours\n\nmine'],
    ['deleted here', { base: 'a', mine: '', theirs: 'a' }, undefined],
    ['deleted there', { base: 'a', mine: 'a' }, undefined],
    ['deleted here, changed there', { base: 'a', mine: '', theirs: 'b' }, 'b'],
    ['changed here, deleted there', { base: 'a', mine: 'b' }, 'b'],
    ['new here', { mine: 'b' }, 'b'],
  ])('%s', (_name, versions, merged) => expect(mergeText(versions)).toBe(merged))
})

describe('mergeList', () => {
  it('takes the additions and the removals of both sides', () => {
    expect(mergeList({ base: ['a', 'b', 'c'], mine: ['a', 'b', 'x'], theirs: ['b', 'c', 'y'] })).toEqual([
      'b',
      'x',
      'y',
    ])
  })
  it('without a common past keeps everything', () => {
    expect(mergeList({ mine: ['a'], theirs: ['b'] })).toEqual(['a', 'b'])
  })
  it('keeps the order of the side that changed it', () => {
    expect(mergeList({ base: ['a', 'b'], mine: ['a', 'b'], theirs: ['b', 'a'] })).toEqual(['b', 'a'])
  })
})

describe('mergeValue', () => {
  it('of two changes the newer one stays', () => {
    expect(mergeValue({ base: 3, mine: 1, theirs: 5 }, true)).toBe(1)
    expect(mergeValue({ base: 3, mine: 1, theirs: 5 }, false)).toBe(5)
  })
  it("a guest's gives way to the account's, however new it is", () => {
    expect(mergeValue({ mine: 1, theirs: 5 }, true)).toBe(5)
  })
})
