import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocalBooks } from '../composables/useLocalBooks'
import { useLocalData } from '../composables/useLocalData'
import { STORAGE } from '../constants/storage'
import { clearAll } from '../test/idbMemory'
import type { LocalBook } from '../types'
import { createBackup, parseBackup, restoreBackup } from './backup'

vi.mock('idb-keyval', () => import('../test/idbMemory'))

const documentOf = (preferences: Record<string, string>) =>
  JSON.stringify({ format: 'leerio-backup', version: 1, created: '2026-12-02', preferences, data: {} })

const fromFiles: LocalBook = { id: 'lb:1', title: 'Свій запис', author: 'Автор', tracks: [], addedAt: '' }

describe('portable backup', () => {
  beforeEach(() => {
    localStorage.clear()
    clearAll()
    useLocalBooks().localBooks.value = []
  })

  it('refuses account and entitlement secrets', () => {
    expect(() => parseBackup(documentOf({ leerio_user: '{}' }))).toThrow()
    expect(() => parseBackup(documentOf({ leerio_pro: '{}' }))).toThrow()
  })

  it('restores missing positions but keeps current progress', async () => {
    const existing = JSON.stringify({ track_index: 2, position: 60 })
    localStorage.setItem('leerio_pos_a', existing)
    await restoreBackup(
      documentOf({
        leerio_pos_a: JSON.stringify({ track_index: 0, position: 1 }),
        leerio_pos_b: JSON.stringify({ track_index: 1, position: 20 }),
      }),
    )
    expect(localStorage.getItem('leerio_pos_a')).toBe(existing)
    expect(JSON.parse(localStorage.getItem('leerio_pos_b')!)).toEqual({ track_index: 1, position: 20 })
  })

  it('a place in a file is of no device, also in a file of an earlier version', async () => {
    const place = { track_index: 1, position: 20, updated: '2026-12-26T10:00:00Z' }
    const mine = JSON.stringify({ ...place, by: 'me', seen: 's', sent: place.updated, heard: 40 })
    localStorage.setItem('leerio_pos_a', mine)
    await useLocalData().setPosition('a', JSON.parse(mine))
    const file = await createBackup()
    expect(file).not.toMatch(/\\?"(by|seen|sent|heard)\\?":/)
    localStorage.clear()
    await restoreBackup(documentOf({ leerio_pos_a: mine }))
    expect(JSON.parse(localStorage.getItem('leerio_pos_a')!)).toEqual(place)
  })

  it('rejects invalid positions before modifying the library', async () => {
    await expect(restoreBackup(documentOf({ leerio_pos_a: '{"track_index":-1,"position":0}' }))).rejects.toThrow()
    expect(localStorage.length).toBe(0)
  })

  it('an empty device can be saved as well', async () => {
    expect(parseBackup(await createBackup()).books).toEqual([])
  })

  it('everything written about books comes back on another device', async () => {
    const local = useLocalData()
    localStorage.setItem(STORAGE.LOCAL_BOOKS, JSON.stringify([fromFiles]))
    useLocalBooks().localBooks.value = [fromFiles]
    localStorage.setItem('leerio_pos_7', JSON.stringify({ track_index: 1, position: 20 }))
    await local.setProgress('7', 42)
    await local.setPosition('7', { track_index: 1, position: 20 })
    await local.setSettings({ yearly_goal: 12 })
    await local.setRecord('statuses', '7', 'reading')
    await local.setRecord('notes', 'lb:1', 'Думка')
    await local.setRecord('tags', '7', ['дорога'])
    await local.setRecord('ratings', '7', 5)
    // What one server and one account know about them stays behind
    await local.markChanged('ratings', '7')
    await local.setSyncRow('notes', '7', { base: 'Стара' })
    await local.addBookmark('lb:1', { track: 1, time: 5, note: 'тут', ts: '', uid: 'm9', seen: 's', base: 'там' })
    await local.addQuote({ text: 'Рядок', book: 'Кобзар', author: '', ts: '', uid: 'q3', seen: 's', base: 'Рядок' })
    await local.addQuote({ text: 'Стерта', book: 'Кобзар', author: '', ts: '', uid: 'q4', deleted: true })
    await local.saveCollection({ id: 5, name: 'Полиця', books: ['7', 'lb:1'], description: '', created: '' })
    const file = await createBackup()

    localStorage.clear()
    clearAll()
    useLocalBooks().localBooks.value = []
    await restoreBackup(file)

    expect(localStorage.getItem('leerio_pos_7')).toContain('20')
    expect(await local.getAllProgress()).toEqual({ '7': 42 })
    expect(await local.getPosition('7')).toEqual({ track_index: 1, position: 20 })
    expect(await local.getSettings()).toMatchObject({ yearly_goal: 12 })
    expect(await local.getRecords('statuses')).toEqual({ '7': 'reading' })
    expect(await local.getRecords('notes')).toEqual({ 'lb:1': 'Думка' })
    expect(await local.getRecords('tags')).toEqual({ '7': ['дорога'] })
    expect(await local.getRecords('ratings')).toEqual({ '7': 5 })
    expect((await local.getSyncRows('ratings')).size + (await local.getSyncRows('notes')).size).toBe(0)
    expect(await local.getBookmarks('lb:1')).toEqual([expect.not.objectContaining({ seen: 's' })])
    expect(await local.storedQuotes()).toEqual([expect.objectContaining({ text: 'Рядок' })])
    expect(await local.getCollections()).toMatchObject([{ name: 'Полиця', books: ['7', 'lb:1'] }])
    // The book from files is named, though its sound is not here
    expect(await local.getKnownBooks()).toMatchObject([{ id: 'lb:1', title: 'Свій запис', mp3_count: 0 }])
    expect(parseBackup(await createBackup()).books).toEqual([{ id: 'lb:1', title: 'Свій запис', author: 'Автор' }])
  })

  it('what a book has here and what it has in the file stand together', async () => {
    const local = useLocalData()
    const mark = (time: number, note: string) => ({ track: 0, time, note, ts: '' })
    await local.setRecord('notes', '7', 'Рядок\nз копії')
    await local.setRecord('tags', '7', ['дорога'])
    await local.setRecord('ratings', '7', 5)
    await local.addBookmark('7', mark(5, 'з копії'))
    await local.addBookmark('7', mark(9, 'спільна'))
    const file = await createBackup()
    clearAll()
    await local.setRecord('notes', '7', 'Рядок\nзвідси')
    await local.setRecord('tags', '7', ['вечір'])
    await local.setRecord('ratings', '7', 3)
    await local.addBookmark('7', mark(9, 'спільна'))
    for (let i = 0; i < 2; i++) {
      await restoreBackup(file)
      expect(await local.getRecord('notes', '7')).toBe('Рядок\nзвідси\nз копії')
      expect((await local.getRecord('tags', '7'))!.sort()).toEqual(['вечір', 'дорога'])
      expect(await local.getRecord('ratings', '7')).toBe(3)
      expect((await local.getBookmarks('7')).map((b) => b.note).sort()).toEqual(['з копії', 'спільна'])
    }
  })

  it.each([
    ['quotes', { id: 1, book: 'Кобзар' }],
    ['collections', { id: 1, name: 'Полиця' }],
  ])('a damaged entry of %s is refused as a whole', async (domain, entry) => {
    const file = { ...JSON.parse(documentOf({})), data: { notes: [['7', 'Думка']], [domain]: [['1', entry]] } }
    await expect(restoreBackup(JSON.stringify(file))).rejects.toThrow()
    expect(await useLocalData().getRecords('notes')).toEqual({})
  })
})
