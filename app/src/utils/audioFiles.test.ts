import { describe, expect, it } from 'vitest'
import { trackDisplayName } from './format'
import {
  chapterFileNames,
  compareFileNames,
  guessBookMeta,
  isAudioFile,
  isUploadable,
  moveItem,
  renamedChapter,
} from './audioFiles'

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

describe('guessBookMeta', () => {
  const files = (...names: string[]) => names.map((name) => new File([], name))

  it('takes the folder when there is one, and the author only from "Author - Title"', () => {
    const inFolder = new File([], '01.mp3')
    Object.defineProperty(inFolder, 'webkitRelativePath', { value: 'Чехов - Рассказы/CD1/01.mp3' })
    expect(guessBookMeta([inFolder])).toEqual({ author: 'Чехов', title: 'Рассказы' })
    expect(guessBookMeta(files('Толстой - Война и мир.mp3'))).toEqual({ author: 'Толстой', title: 'Война и мир' })
    expect(guessBookMeta(files('01-глава.mp3'))).toEqual({ author: '', title: '01-глава' })
  })

  it.each([
    [['Глава 1.mp3', 'Глава 2.mp3'], ''],
    [['Глава 10.mp3', 'Глава 11.mp3'], ''],
    [['Том 1 Глава 1.mp3', 'Том 1 Глава 2.mp3'], ''],
    [['01 Начало.mp3', '02 Конец.mp3'], ''],
    [['Пролог.mp3', 'Послесловие.mp3'], ''],
    [['Глава 1.mp3'], ''],
    [['1984.mp3'], '1984'],
    [['Дюна_01.mp3', 'Дюна_02.mp3'], 'Дюна'],
    [['Вий (1).mp3', 'Вий (2).mp3'], 'Вий'],
    [['Шевченко - Кобзар 01.mp3', 'Шевченко - Кобзар 02.mp3'], 'Кобзар'],
  ])('%j: a chapter never names the book → %j', (names, title) => {
    expect(guessBookMeta(files(...names)).title).toBe(title)
  })
})

it('chapters whose names repeat keep the folder of their part, others only their names', () => {
  expect(chapterFileNames(['Book/CD 1/01.mp3', 'Book/CD 2/01.mp3'])).toEqual(['CD 1 - 01.mp3', 'CD 2 - 01.mp3'])
  expect(chapterFileNames(['Book/CD 1/01.mp3', 'Book/CD 2/02.mp3'])).toEqual(['01.mp3', '02.mp3'])
})

it('a chapter is shown exactly as it was renamed', () => {
  const t = (key: string) => key
  for (const name of ['Пролог', 'Mr.Smith', '1. Начало']) {
    expect(trackDisplayName(renamedChapter('01.m4a', name), 0, t)).toBe(name)
  }
})
