import { expect, it, vi } from 'vitest'
import type { Book } from '../types'

vi.mock('../api', () => ({
  apiUrl: (path: string) => path,
  coverUrl: (id: string) => `/c/${id}`,
  userBookCoverUrl: (slug: string) => `/u/${slug}`,
}))

localStorage.setItem('leerio_local_books', JSON.stringify([{ id: 'lb:1', coverDataUrl: 'data:own' }, { id: 'lb:2' }]))
localStorage.setItem(
  'leerio_fs_books',
  JSON.stringify({
    'fs:a': { id: 'fs:a', coverUrl: 'https://covers/a.jpg' },
    'fs:b': { id: 'fs:b', coverUrl: 'https://covers/b.jpg', coverDataUrl: 'data:chosen' },
  }),
)
const { bookCover } = await import('./bookCover')
const cover = (book: Partial<Book>) => bookCover(book as Book)

it('a book on the device shows the cover it was added with', () => {
  expect(cover({ id: 'lb:1' })).toBe('data:own')
  expect(cover({ id: 'lb:2' })).toBe('')
  expect(cover({ id: 'fs:b' })).toBe('data:chosen')
})

it('a cover found online is shown only while online covers are allowed', () => {
  expect(cover({ id: 'fs:a' })).toBe('')
  localStorage.setItem('leerio_online_covers', 'true')
  expect(cover({ id: 'fs:a' })).toBe('https://covers/a.jpg')
})

it('catalog and uploaded books ask the server only when they have a cover', () => {
  expect(cover({ id: '7', has_cover: true })).toBe('/c/7')
  expect(cover({ id: 'ub:u1:slug', has_cover: true })).toBe('/u/slug')
  expect(cover({ id: '7' })).toBe('')
})
