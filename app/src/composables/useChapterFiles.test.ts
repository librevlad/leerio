import { describe, expect, it } from 'vitest'
import { isAudioFile } from '../utils/audioFiles'
import { useChapterFiles } from './useChapterFiles'

const file = (name: string, folder = '') => {
  const f = new File(['x'], name)
  if (folder) Object.defineProperty(f, 'webkitRelativePath', { value: `${folder}/${name}` })
  return f
}

describe('useChapterFiles', () => {
  const setup = () => {
    const chapters = useChapterFiles(isAudioFile)
    return { ...chapters, names: () => chapters.files.value.map((f) => f.name) }
  }

  it('puts files in reading order, whatever order they were picked in', () => {
    const { add, names } = setup()
    add([file('10.mp3'), file('2.mp3'), file('cover.jpg')])
    add([file('1.mp3'), file('2.mp3')])
    expect(names()).toEqual(['1.mp3', '2.mp3', '10.mp3'])
  })

  it('keeps the order set by hand when more files come', () => {
    const { add, move, names } = setup()
    add([file('1.mp3'), file('2.mp3'), file('3.mp3')])
    move(2, 0)
    add([file('10.mp3'), file('0.mp3')])
    expect(names()).toEqual(['3.mp3', '1.mp3', '2.mp3', '0.mp3', '10.mp3'])
  })

  it('keeps equal names from different folders apart, and removes one', () => {
    const { files, add, remove } = setup()
    add([file('01.mp3', 'Book/CD10'), file('01.mp3', 'Book/CD2')])
    expect(files.value.map((f) => f.webkitRelativePath)).toEqual(['Book/CD2/01.mp3', 'Book/CD10/01.mp3'])
    remove(0)
    expect(files.value.map((f) => f.webkitRelativePath)).toEqual(['Book/CD10/01.mp3'])
  })
})
