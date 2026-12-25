import { describe, expect, it } from 'vitest'
import { compareFileNames, guessBookMeta, isAudioFile, isUploadable, moveItem } from './audioFiles'

describe('compareFileNames', () => {
  it.each([
    [
      ['03.mp3', '01.mp3', '02.mp3'],
      ['01.mp3', '02.mp3', '03.mp3'],
    ],
    [
      ['10.mp3', '2.mp3', '1.mp3'],
      ['1.mp3', '2.mp3', '10.mp3'],
    ],
    [
      ['Глава 10.mp3', 'Глава 2.m4a', 'глава 1.mp3'],
      ['глава 1.mp3', 'Глава 2.m4a', 'Глава 10.mp3'],
    ],
    [
      ['CD10 - 01.mp3', 'CD2 - 10.mp3', 'CD2 - 9.mp3'],
      ['CD2 - 9.mp3', 'CD2 - 10.mp3', 'CD10 - 01.mp3'],
    ],
    [
      ['Book/CD 10/01.mp3', 'Book/CD 2/02.mp3', 'Book/CD 2/01.mp3'],
      ['Book/CD 2/01.mp3', 'Book/CD 2/02.mp3', 'Book/CD 10/01.mp3'],
    ],
    [
      ['Глава 1 часть 2.mp3', 'Глава 1.mp3'],
      ['Глава 1.mp3', 'Глава 1 часть 2.mp3'],
    ],
  ])('%j → %j', (picked, expected) => {
    expect([...picked].sort(compareFileNames)).toEqual(expected)
  })
})

describe('moveItem', () => {
  it('moves one item and leaves the list alone at the edges', () => {
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
    expect(moveItem(['a', 'b'], 1, 2)).toEqual(['a', 'b'])
  })
})

it('an archive goes to the server only', () => {
  const zip = new File([], 'book.ZIP')
  expect(isUploadable(zip)).toBe(true)
  expect(isAudioFile(zip)).toBe(false)
  expect(isAudioFile(new File([], 'voice', { type: 'audio/aac' }))).toBe(true)
  expect(isAudioFile(new File([], 'cover.jpg', { type: 'image/jpeg' }))).toBe(false)
})

it('guesses the author only from "Author - Title", of the folder when there is one', () => {
  const inFolder = new File([], '01.mp3')
  Object.defineProperty(inFolder, 'webkitRelativePath', { value: 'Чехов - Рассказы/CD1/01.mp3' })
  expect(guessBookMeta(inFolder)).toEqual({ author: 'Чехов', title: 'Рассказы' })
  expect(guessBookMeta(new File([], 'Толстой - Война и мир.mp3'))).toEqual({ author: 'Толстой', title: 'Война и мир' })
  expect(guessBookMeta(new File([], '01-глава.mp3'))).toEqual({ author: '', title: '01-глава' })
})
