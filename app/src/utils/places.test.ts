import { describe, expect, it, vi } from 'vitest'
import { compareFileNames } from './audioFiles'
import type { Bookmark } from '../types'
import { chapterHere, folderOrder, marksAfter, marksIn } from './places'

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
    ['the next one of a numbered name', 'Кобзар (2).mp3', 1, files('Кобзар (1).mp3', 'Кобзар (3).mp3'), undefined],
    ['the one before is all there is', 'Кобзар (2).mp3', 1, files('Кобзар (1).mp3'), undefined],
    ['a number in brackets', 'Кобзар (2).mp3', 1, files('01.mp3', '02.mp3', '03.mp3'), 1],
    [
      'a prologue, and the numbers of both',
      '01 - Пролог.mp3',
      0,
      files('02 - Глава 1.mp3', '03 - Глава 2.mp3'),
      undefined,
    ],
    ['one chapter with a name is left', '01 - Дорога.mp3', 0, files('03 - Река.mp3'), undefined],
    ['one chapter with a name and words is left', 'Глава 1. Дорога.mp3', 0, files('Глава 2. Река.mp3'), undefined],
    [
      'parts and names, another chapter of the part',
      'Часть 1 Глава 1 Дорога.mp3',
      0,
      files('Часть 1 Глава 2 Река.mp3', 'Часть 2 Глава 1 Дом.mp3', 'Часть 2 Глава 2 Лес.mp3'),
      undefined,
    ],
    ['renamed, and the one is missing', '04.mp3', 3, files(...[1, 2, 3, 5, 6].map((n) => `Глава ${n}.mp3`)), undefined],
    ['titles in place of numbers, and not all', '02.mp3', 1, files('Дорога.mp3', 'Река.mp3'), undefined],
    [
      'the number goes through the parts',
      '04.mp3',
      3,
      files('Часть 1 Глава 1.mp3', 'Часть 1 Глава 2.mp3', 'Часть 2 Глава 3.mp3', 'Часть 2 Глава 4.mp3'),
      3,
    ],
    ['zeros before the number', '003.mp3', 2, files('1.mp3', '2.mp3', '3.mp3'), 2],
    ['a number in the title of another', '12.mp3', 11, files('Глава 3. 12 стульев.mp3', 'Глава 4. Дом.mp3'), undefined],
    [
      'another number, the same name',
      '02 - Дорога.mp3',
      1,
      files('01 - Вступ.mp3', '02 - Река.mp3', '03 - Дорога.mp3'),
      2,
    ],
    ['the same name twice', '02 Глава.mp3', 1, files('01 Глава.mp3', '02 Глава.m4a', '03 Глава.mp3'), 1],
    ['the place has no name', undefined, 1, files('Вступ.mp3', 'Дім.mp3'), 1],
    ['no files at all', '01.mp3', 0, files(), undefined],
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

describe('names of audiobooks', () => {
  const two = (n: number) => String(n).padStart(2, '0')
  const title = (i: number) =>
    `${['Дорога', 'Йод', 'Вступ', 'Старый дом', 'Ночь'][i % 5]} ${'абвгдежзик'[i % 10]}${'лмнопрстуфхц'[Math.floor(i / 10)]}`
  const disc = (i: number) => Math.floor(i / 5) + 1
  const inDisc = (i: number) => (i % 5) + 1
  const numbered: Record<string, (i: number, count: number) => string> = {
    number: (i) => String(i + 1).padStart(3, '0'),
    'number without zeros': (i) => `${i + 1}`,
    chapter: (i) => `Глава ${i + 1}`,
    'number first': (i) => `${i + 1} глава`,
    'chapter of': (i, count) => `Глава ${i + 1} из ${count}`,
    'number and name': (i) => `${two(i + 1)} - ${title(i)}`,
    'chapter and name': (i) => `Глава ${i + 1}. ${title(i)}`,
    'number of the book': (i) => `Ведьмак 3 - ${two(i + 1)}`,
    year: (i) => `1984 - ${two(i + 1)}`,
    'two years': (i) => `Оруэлл - 1984 (2019) - ${two(i + 1)}`,
    brackets: (i) => `Кобзар (${i + 1})`,
  }
  const all: typeof numbered = {
    ...numbered,
    name: title,
    'parts numbered through': (i) => `Часть ${disc(i)} Глава ${i + 1}`,
    prologue: (i) => (i ? `${two(i + 1)} - Глава ${i}` : '01 - Пролог'),
    discs: (i) => `CD ${disc(i)} - ${two(inDisc(i))}`,
    'discs and names': (i) => `CD${disc(i)} - ${two(inDisc(i))} - ${title(i)}`,
    'parts and names': (i) => `Часть ${disc(i)} Глава ${inDisc(i)} ${title(i)}`,
    'discs in short': (i) => `${disc(i)}-${two(inDisc(i))} ${title(i)}`,
    'numbers in names': (i) => `${two(i + 1)} - ${['10 негритят', 'Палата № 6', '1941 год', 'Дорога'][i % 4]}`,
  }
  const COUNTS = [3, 12, 110]
  const shelf = (chapters: number[], name: (i: number) => string) =>
    chapters.map((i) => ({ i, name: name(i) })).sort((a, b) => compareFileNames(a.name, b.name))
  const found = (from: ReturnType<typeof shelf>, index: number, here: ReturnType<typeof shelf>) => {
    const place = { track_index: index, position: 33, filename: from[index]!.name }
    const chapter = chapterHere(place, files(...here.map(({ name }) => name)))
    return chapter === undefined ? undefined : here[chapter]!.i
  }
  const changed: Record<string, (name: string) => string> = {
    'as they were': (name) => `${name}.mp3`,
    'in another format': (name) => `${name}.M4A`,
    'from a Mac, in other letters': (name) => `${name.toUpperCase().normalize('NFD')}.mp3`,
  }

  it.each(Object.keys(all))('%s: a chapter is found or missing, never another one', (kind) => {
    for (const count of COUNTS) {
      const chapters = [...Array(count).keys()]
      const from = shelf(chapters, (i) => `${all[kind]!(i, count)}.mp3`)
      const kept = [
        chapters,
        chapters.filter((i) => i % 3),
        chapters.filter((i) => i % 2),
        chapters.slice(0, Math.ceil(count / 2)),
        chapters.slice(Math.floor(count / 2)),
      ]
      for (const [how, change] of Object.entries(changed)) {
        for (const here of kept) {
          const files = shelf(here, (i) => change(all[kind]!(i, count)))
          from.forEach(({ i, name }, index) => {
            // One file without a number may as well be the whole book
            if (files.length === 1 && !/\d.*\./.test(name)) return
            expect(found(from, index, files), `${how}: ${name} among ${here.length}`).toBe(
              here.includes(i) ? i : undefined,
            )
          })
        }
      }
    }
  })

  it('renamed from one way to another: the same chapter', () => {
    const lost = new Set<string>()
    for (const count of COUNTS) {
      const chapters = [...Array(count).keys()]
      for (const [before, name] of Object.entries(numbered)) {
        for (const [now, rename] of Object.entries(numbered)) {
          const from = shelf(chapters, (i) => `${name(i, count)}.mp3`)
          const here = shelf(chapters, (i) => `${rename(i, count)}.mp3`)
          from.forEach(({ i, name }, index) => {
            if (count > 100 && index % 10) return
            const chapter = found(from, index, here)
            if (chapter === undefined) lost.add(`${before} > ${now}`)
            else expect(chapter, `${name}, ${now}`).toBe(i)
          })
        }
      }
    }
    expect([...lost]).toEqual([])
  })
})

describe('a folder whose files have other names now', () => {
  it.each([
    ['a prologue is added', ['Chapter 1', 'Chapter 2'], ['00 - Prologue', '01 - Chapter', '02 - Chapter'], [-1, 0, 1]],
    ['the first one is gone', ['01', '02', '03'], ['Глава 2', 'Глава 3'], [1, 2]],
    ['the same words, the first one is gone', ['1 Глава', '2 Глава', '3 Глава'], ['Глава 2', 'Глава 3'], [1, 2]],
    ['numbers before the names', ['Вступ', 'Дорога'], ['01 Вступ', '02 Дорога'], [0, 1]],
    ['titles in place of numbers', ['01', '02'], ['Вступ', 'Дорога'], [0, 1]],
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

describe('the chapter of a bookmark', () => {
  const here = marksIn(files('01.mp3', '02.mp3'))

  it('by the name of its file; of an earlier version or with the chapters on their way, by its number', () => {
    expect(here({ track: 0, filename: '02.mp3' })).toBe(1)
    expect(here({ track: 1, filename: '03.mp3' })).toBeUndefined()
    expect(here({ track: 1 })).toBe(1)
    expect(marksIn([])({ track: 1, filename: '03.mp3' })).toBe(1)
  })

  const BEFORE = ['01.mp3', '02.mp3', '03.mp3']
  type Case = [string, Pick<Bookmark, 'track' | 'filename'>, number[], string[], 'same' | 'lost' | [number, string]]
  it.each<Case>([
    ['its name still tells it', { track: 1, filename: '02.mp3' }, [-1, 0, 1, 2], ['00.mp3', ...BEFORE], 'same'],
    [
      'its file has another name',
      { track: 1, filename: '02.mp3' },
      [0, 1],
      ['01.mp3', 'Дорога.mp3'],
      [1, 'Дорога.mp3'],
    ],
    ['its file is gone', { track: 1, filename: '02.mp3' }, [0, 2], ['01.mp3', '03.mp3'], 'same'],
    ['its file is gone, and it had no name', { track: 1 }, [0, 2], ['01.mp3', '03.mp3'], [1, '02.mp3']],
    [
      'its file is gone, and another one has the name',
      { track: 1, filename: '02.mp3' },
      [0, 2],
      BEFORE.slice(0, 2),
      'lost',
    ],
    ['it was never here', { track: 8, filename: '09.mp3' }, [0, 2], ['01.mp3', '03.mp3'], 'same'],
    ['it had no name, and stands where it stood', { track: 0 }, [0, 2], ['01.mp3', '03.mp3'], 'same'],
    ['it had no name, and moved', { track: 2 }, [0, 2], ['01.mp3', '03.mp3'], [2, '03.mp3']],
  ])('once the files of the folder are others: %s', (_name, mark, order, now, expected) => {
    const next = marksAfter(order, now, BEFORE, true)(mark)
    if (expected === 'same') expect(next).toBe(mark)
    else expect(next && [next.track, next.filename]).toEqual(expected === 'lost' ? undefined : expected)
  })

  it('a chapter deleted from a book of the server takes its bookmarks along', () => {
    const after = marksAfter([0, 2], ['01.mp3', '03.mp3'], BEFORE, false)
    expect(after({ track: 1, filename: '02.mp3' })).toBeUndefined()
    const far = { track: 8, filename: '09.mp3' }
    expect(after(far)).toBe(far)
  })

  it('a file that is not here: the order does not give another one for it, unless that is the whole book', () => {
    const mark = { track: 2, filename: '07 Гора.mp3' }
    expect(marksIn(files('01.mp3', '02.mp3', '03.mp3'))(mark)).toBeUndefined()
    expect(marksIn(files('Кобзар.mp3'))({ track: 0, filename: 'Шевченко.mp3' })).toBe(0)
  })

  it('a chapter that is not here is looked for once, however often the list asks', () => {
    const chapterOf = marksIn(files('01 - Дорога.mp3', '02 - Річка.mp3', '03 - Дім.mp3'))
    const mark = { track: 6, filename: '07 - Море.mp3' }
    expect(chapterOf(mark)).toBeUndefined()
    const readName = vi.spyOn(String.prototype, 'normalize')
    expect(chapterOf({ ...mark })).toBeUndefined()
    expect(readName).not.toHaveBeenCalled()
    readName.mockRestore()
  })
})
