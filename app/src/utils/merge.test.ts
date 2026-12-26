import { describe, expect, it } from 'vitest'
import { mergeList, mergeProgress, mergeText, mergeValue } from './merge'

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
    ['added below on both', { base: 'a', mine: 'a\nb', theirs: 'a\nc' }, 'a\nc\nb'],
    ['added above and changed', { base: 'a', mine: 'x\na', theirs: 'c' }, 'x\nc'],
    ['different lines', { base: 'a\nb\nc', mine: 'A\nb\nc', theirs: 'a\nb\nC' }, 'A\nb\nC'],
    ['different words', { base: 'one two three', mine: 'one 2 three', theirs: 'one two 3' }, 'one 2 3'],
    ['the same word: both lines', { base: 'x\none two', mine: 'x\none 2', theirs: 'x\none II' }, 'x\none II\n\none 2'],
    ['typed on in both', { base: 'milk', mine: 'milk and bread', theirs: 'milk and tea' }, 'milk and tea and bread'],
    ['never met, a part shared', { mine: 'a\nb', theirs: 'a\nc' }, 'a\nc\nb'],
    [
      'one line is a part of the other',
      { base: 'a', mine: 'a\nглава 1', theirs: 'a\nглава 12' },
      'a\nглава 12\nглава 1',
    ],
    ['one text is a part of the other', { mine: 'глава 1', theirs: 'глава 12' }, 'глава 12\n\nглава 1'],
    [
      'never met: words are not glued',
      { mine: 'дописано на Д2 без сети', theirs: 'дописано на Д1 без сети' },
      'дописано на Д1 без сети\n\nдописано на Д2 без сети',
    ],
    [
      'never met, two endings: not woven into one',
      { mine: 'записано раніше, дописано в прежнем приложении', theirs: 'записано раніше, дописано в новом' },
      'записано раніше, дописано в новом\n\nзаписано раніше, дописано в прежнем приложении',
    ],
  ])('%s', (_name, versions, merged) => expect(mergeText(versions)).toBe(merged))

  /** The same sequence of edits every time */
  function dice(seed: number) {
    return (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * n)
    }
  }

  it('loses nothing written on either side, and repeats nothing when edited in turns', () => {
    const roll = dice(7)
    let fresh = 0
    function edit(text: string) {
      const written: string[] = []
      let next = text
      for (let i = 0; i <= roll(3); i++) {
        const pieces = next.split(/(\s+)/)
        const at = roll(pieces.length + 1)
        const word = `w${fresh++}`
        if (roll(4) === 0) pieces.splice(at, 1 + roll(3))
        else {
          written.push(word)
          pieces.splice(at, roll(2), ['', ' ', '\n'][roll(3)] + word + ['', ' ', '\n'][roll(3)])
        }
        next = pieces.join('')
      }
      return { next, written: written.filter((word) => next.includes(word)) }
    }
    for (let round = 0; round < 400; round++) {
      let base = 'a b c\nd e f\n\ng h'
      for (let turn = 0; turn < 4; turn++) {
        const [mine, theirs] = [edit(base), edit(base)]
        const merged = mergeText({ base, mine: mine.next, theirs: theirs.next }) ?? ''
        for (const word of [...mine.written, ...theirs.written]) expect(merged).toContain(word)
        base = merged
      }
    }
  })

  it('one note edited in turns on two devices grows by what was added only', () => {
    let base = 'Перша думка про книгу'
    for (let i = 0; i < 6; i++) {
      const merged = mergeText({ base, mine: `${base} тут${i}`, theirs: `${base} там${i}` })!
      expect(merged.length).toBe(base.length + 10)
      base = merged
    }
  })

  it('a long text changed at both ends is put together at once', () => {
    const base = Array.from({ length: 5000 }, (_, i) => `s${i}`).join('\n')
    expect(mergeText({ base, mine: base + '\nmine', theirs: 'theirs\n' + base })).toBe(`theirs\n${base}\nmine`)
  })
})

it('progress: the one that changed, of two the further', () => {
  expect(mergeProgress({ base: 100, mine: 100, theirs: 20 })).toBe(20)
  expect(mergeProgress({ base: 20, mine: 40, theirs: 30 })).toBe(40)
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
  it('the newer one, without a common past as well', () => {
    expect(mergeValue({ mine: 1, theirs: 5 }, true)).toBe(1)
    expect(mergeValue({ mine: 1, theirs: 5 }, false)).toBe(5)
  })
})
