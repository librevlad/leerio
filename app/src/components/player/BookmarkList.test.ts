import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n from '../../i18n'
import type { Bookmark } from '../../types'
import BookmarkList from './BookmarkList.vue'

const bookmarks = [
  { id: 1, track: 0, time: 65, note: '', ts: '' },
  { id: 2, track: 1, time: 5, note: 'Цитата', ts: '' },
]
const names = ['Глава 1', 'Глава 2']
const list = (missing = -1) =>
  mount(BookmarkList, {
    props: {
      bookmarks,
      chapterOf: ({ track }: Bookmark) => names[track]!,
      isHere: ({ track }: Bookmark) => track !== missing,
      formatTime: (s: number) => `${s} с`,
    },
    global: { plugins: [i18n] },
  })

describe('BookmarkList', () => {
  it('names a mark by its note, or by its chapter when there is none', () => {
    const rows = list().findAll('[data-testid="bookmark"]')
    expect(rows.map((r) => r.text())).toEqual(['Глава 165 с', 'ЦитатаГлава 25 с'])
  })

  it('the file of the chapter is not here: it is named, and no other one opens in its place', async () => {
    i18n.global.locale.value = 'ru'
    const w = list(0)
    const open = w.find('[data-testid="bookmark"] button')
    expect(open.text()).toContain('«Глава 1» здесь нет')
    await open.trigger('click')
    expect(w.emitted('open')).toBeUndefined()
  })

  it('opens the place, saves a changed note, shares and deletes', async () => {
    const w = list()
    const row = w.findAll('[data-testid="bookmark"]')[1]!
    await row.findAll('button')[0]!.trigger('click')
    expect(w.emitted('open')).toEqual([[bookmarks[1]]])

    const edit = row.findAll('button')[1]!
    await edit.trigger('click')
    const buttons = row.findAll('form button')
    await buttons[1]!.trigger('click')
    await buttons[2]!.trigger('click')
    expect(w.emitted('share')).toEqual([[bookmarks[1]]])
    expect(w.emitted('remove')).toEqual([[bookmarks[1]]])
    await edit.trigger('click')

    await row.find('input').setValue('  Новая заметка ')
    await row.find('form').trigger('submit')
    expect(w.emitted('note')).toEqual([[bookmarks[1], 'Новая заметка']])
    expect(row.find('form').exists()).toBe(false)

    await edit.trigger('click')
    await row.find('form').trigger('submit')
    expect(w.emitted('note')).toHaveLength(1)
  })

  it('Esc leaves the note as it was and goes no further', async () => {
    const w = list()
    const row = w.findAll('[data-testid="bookmark"]')[1]!
    await row.findAll('button')[1]!.trigger('click')
    const further = vi.fn()
    w.element.addEventListener('keydown', further)
    await row.find('input').trigger('keydown', { key: 'Escape' })
    expect(row.find('form').exists()).toBe(false)
    expect(further).not.toHaveBeenCalled()
  })

  it('a mark deleted while it is open for a change is gone', async () => {
    const w = list()
    const row = w.findAll('[data-testid="bookmark"]')[1]!
    await row.findAll('button')[1]!.trigger('click')
    await row.findAll('form button')[2]!.trigger('click')
    await w.setProps({ bookmarks: [bookmarks[0]!] })
    expect(w.findAll('[data-testid="bookmark"]')).toHaveLength(1)
  })

  it('a typed text is not left without a question', async () => {
    const answer = vi.fn(() => false)
    vi.stubGlobal('confirm', answer)
    const w = list()
    const row = w.findAll('[data-testid="bookmark"]')[1]!
    const pencil = row.findAll('button')[1]!
    await pencil.trigger('click')
    await row.find('input').setValue('Новая')
    await row.find('input').trigger('keydown', { key: 'Escape' })
    await pencil.trigger('click')
    expect(answer).toHaveBeenCalledTimes(2)
    expect((row.find('input').element as HTMLInputElement).value).toBe('Новая')
    answer.mockReturnValue(true)
    await row.find('input').trigger('keydown', { key: 'Escape' })
    expect(row.find('form').exists()).toBe(false)
    expect(w.emitted('note')).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('a mark changed or deleted elsewhere meanwhile: the field stays, and tells what it was opened with', async () => {
    const w = list()
    await w.findAll('[data-testid="bookmark"]')[1]!.findAll('button')[1]!.trigger('click')
    await w.find('input').setValue('Новая')
    await w.setProps({ bookmarks: [{ ...bookmarks[1]!, note: 'С планшета' }] })
    await w.setProps({ bookmarks: [] })
    expect((w.find('input').element as HTMLInputElement).value).toBe('Новая')
    await w.find('form').trigger('submit')
    expect(w.emitted('note')).toEqual([[bookmarks[1], 'Новая']])
  })
})
