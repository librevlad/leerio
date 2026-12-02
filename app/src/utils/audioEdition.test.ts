import { describe, expect, it } from 'vitest'
import { matchesEdition } from './audioEdition'
import type { AudioEdition, FsBookMeta } from '../types'

const book: FsBookMeta = {
  id: 'fs:test',
  title: 'Test',
  author: '',
  folderPath: 'Audiobooks/Test',
  tracks: [{ index: 0, filename: '01.mp3', path: 'Audiobooks/Test/01.mp3', duration: 60 }],
  sizeBytes: 100,
  synced: false,
  addedAt: '',
}
const edition: AudioEdition = {
  id: 'edition:' + 'a'.repeat(64),
  files: [{ path: 'Audiobooks/Test/01.mp3', size: 100, modified: 100 }],
}

describe('audio edition', () => {
  it('requires the exact ordered track paths and a well-formed digest', () => {
    expect(matchesEdition(book, edition)).toBe(true)
    expect(matchesEdition(book, { ...edition, id: 'edition:invalid' })).toBe(false)
    expect(matchesEdition(book, { ...edition, files: [] })).toBe(false)
    expect(matchesEdition(book, { ...edition, files: [{ ...edition.files[0]!, path: 'Music/01.mp3' }] })).toBe(false)
  })
})
