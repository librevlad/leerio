import { describe, expect, it } from 'vitest'
import { chapterHere, folderOrder } from './places'

const files = (...names: string[]) => names.map((name) => ({ filename: name, path: `Audiobooks/Кобзар/${name}` }))

describe('the chapter of a place among the files here', () => {
  it.each([
    ['its file moved', '03.mp3', 2, files('01.mp3', '03.mp3'), 1],
    ['its file is missing', '02.mp3', 1, files('01.mp3', '03.mp3'), undefined],
    [
      'its file is missing, and the book has a number too',
      'Том 2 - 05.mp3',
      1,
      files('Том 2 - 01.mp3', 'Том 2 - 06.mp3'),
      undefined,
    ],
    ['its file is missing, and the names have no numbers', 'Дорога.mp3', 1, files('Вступ.mp3', 'Дім.mp3'), undefined],
    ['the files were renamed', '02.mp3', 1, files('Розділ 1.mp3', 'Розділ 2.mp3'), 1],
    ['the files were renamed, and the name has a year', '02.mp3', 1, files('1984 - 1.mp3', '1984 - 2.mp3'), 1],
    ['a book of one file renamed', 'book.mp3', 0, files('Кобзар.m4b'), 0],
    ['one file is left, and not the one', '01.mp3', 0, files('05.mp3'), undefined],
    ['a book of one file renamed with a number', 'Солярис 1961.mp3', 0, files('Лем 01 Солярис.mp3'), 0],
    ['the next one stands in its place', 'CD 2 - 02.mp3', 1, files('CD 2 - 01.mp3', 'CD 2 - 03.mp3'), undefined],
    ['the next one, with a word', '02 - Глава 1.mp3', 1, files('01 - Вступ.mp3', '03 - Глава 2.mp3'), undefined],
    ['the next one, with a name', '02 - Дорога.mp3', 1, files('01 - Вступ.mp3', '03 - Река.mp3'), undefined],
    ['the prologue is missing', 'Пролог.mp3', 0, files('01 Дорога.mp3', '02 Река.mp3'), undefined],
    ['a number was put before the name', 'Дорога.mp3', 1, files('01 Вступ.mp3', '02 Дорога.mp3'), 1],
    ['another format', 'Дорога.mp3', 0, files('Вступ.m4a', 'Дорога.m4a'), 1],
    ['a copy, other letters', 'дорога.mp3', 0, files('Вступ.mp3', 'Дорога (1).MP3'), 1],
    ['a name from a Mac', 'Йод.mp3'.normalize('NFD'), 0, files('Вступ.mp3', 'Йод.mp3'), 1],
    ['the number of chapters in the name', '05.mp3', 4, files(...[1, 2, 3, 4, 5].map((n) => `Глава ${n} из 5.mp3`)), 4],
    ['a number in the title', '03.mp3', 2, files('Ведьмак 3 - 01.mp3', 'Ведьмак 3 - 02.mp3', 'Ведьмак 3 - 03.mp3'), 2],
    ['numbered without the prologue', '03 - Глава.mp3', 2, files('Вступ.mp3', 'Глава 1.mp3', 'Глава 2.mp3'), 2],
    ['the discs were put together', 'CD 2 - 02.mp3', 4, files('01.mp3', '02.mp3', '03.mp3', '04.mp3', '05.mp3'), 4],
    [
      'a prologue was added, and the files renamed',
      'Chapter 1.mp3',
      0,
      files('00 - Prologue.mp3', '01 - Chapter.mp3', '02 - Chapter.mp3'),
      1,
    ],
    ['the first ones are missing, and the files renamed', '01.mp3', 0, files('Глава 2.mp3', 'Глава 3.mp3'), undefined],
    ['the number is past the files here', '08.mp3', 7, files('Глава 1.mp3', 'Глава 2.mp3'), undefined],
    [
      'another number, the same name',
      '02 - Дорога.mp3',
      1,
      files('01 - Вступ.mp3', '02 - Река.mp3', '03 - Дорога.mp3'),
      2,
    ],
    ['the same name twice', '02 Глава.mp3', 1, files('01 Глава.mp3', '02 Глава.m4a', '03 Глава.mp3'), 1],
    ['the place has no name', undefined, 1, files('Вступ.mp3', 'Дім.mp3'), 1],
    ['fewer files', undefined, 2, files('01.mp3', '02.mp3'), undefined],
  ])('%s', (_, filename, track_index, tracks, chapter) => {
    expect(chapterHere({ track_index, position: 33, filename }, tracks)).toBe(chapter)
  })

  it('a chapter renamed in the app is found by the name of its file and by the given one', () => {
    const tracks = [
      { filename: 'Вступ.mp3', path: 'Кобзар/01.mp3' },
      { filename: 'Дім.mp3', path: 'Кобзар/02.mp3' },
    ]
    expect(chapterHere({ track_index: 5, position: 33, filename: '02.mp3' }, tracks)).toBe(1)
    expect(chapterHere({ track_index: 5, position: 33, filename: 'Дім.mp3' }, tracks)).toBe(1)
  })
})

describe('a folder whose files have other names now', () => {
  it.each([
    ['a prologue is added', ['Chapter 1', 'Chapter 2'], ['00 - Prologue', '01 - Chapter', '02 - Chapter'], [-1, 0, 1]],
    ['the first one is gone', ['01', '02', '03'], ['Глава 2', 'Глава 3'], [1, 2]],
    ['the same words, the first one is gone', ['1 Глава', '2 Глава', '3 Глава'], ['Глава 2', 'Глава 3'], [1, 2]],
    ['numbers before the names', ['Вступ', 'Дорога'], ['01 Вступ', '02 Дорога'], [0, 1]],
    ['two change places', ['01 Вступ', '02 Дорога'], ['01 Дорога', '02 Вступ'], [1, 0]],
    [
      'one is put between',
      ['01 Вступ', '02 Дорога', '03 Дім'],
      ['01 Вступ', '02 Річка', '03 Дорога', '04 Дім'],
      [0, -1, 1, 2],
    ],
    [
      'one is gone, the next ones got its numbers',
      ['01 А', '02 Б', '03 В', '04 Г'],
      ['01 А', '02 В', '03 Г'],
      [0, 2, 3],
    ],
    ['one file renamed', ['1', '2', '3'], ['1', '3', 'Глава 2'], [0, 2, 1]],
  ])('%s', (_, before, now, order) => {
    const named = (names: string[]) => files(...names.map((name) => `${name}.mp3`))
    expect(folderOrder(named(before), named(now))).toEqual(order)
  })

  it.each([
    ['two of the same size, one of them moved', [7, 7, 9], [7, 9, 7], [0, 2, 1]],
    ['all of the same size', [7, 7, 7], [7, 7, 7, 7], [0, 1, 2, -1]],
    ['one is removed, the rest got its numbers', [5, 6, 7], [6, 7], [1, 2]],
    ['sizes of before are not known', [undefined, undefined], [6, 5], [0, 1]],
    ['one got other tags', [5, 6, 7], [5, 66, 7], [0, 1, 2]],
    ['one is gone, and a new one came after', [5, 6, 7], [5, 7, 8], [0, 2, -1]],
  ])('numbered files: %s', (_, before, now, order) => {
    const sized = (sizes: (number | undefined)[]) => sizes.map((size, i) => ({ ...files(`0${i + 1}.mp3`)[0]!, size }))
    expect(folderOrder(sized(before), sized(now))).toEqual(order)
  })
})
