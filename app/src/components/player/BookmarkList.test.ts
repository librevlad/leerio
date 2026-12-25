import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n from '../../i18n'
import BookmarkList from './BookmarkList.vue'

const bookmarks = [
  { id: 1, track: 0, time: 65, note: '', ts: '' },
  { id: 2, track: 1, time: 5, note: 'Цитата', ts: '' },
]
const list = () =>
  mount(BookmarkList, {
    props: { bookmarks, trackName: (i: number) => `Глава ${i + 1}`, formatTime: (s: number) => `${s} с` },
    global: { plugins: [i18n] },
  })

describe('BookmarkList', () => {
  it('names a mark by its note, or by its chapter when there is none', () => {
    const rows = list().findAll('[data-testid="bookmark"]')
    expect(rows.map((r) => r.text())).toEqual(['Глава 165 с', 'ЦитатаГлава 25 с'])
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
})
