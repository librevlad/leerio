import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseBackup, restoreBackup } from './backup'

vi.mock('../composables/useLocalData', () => ({
  exportLocalData: vi.fn(async () => ({})),
  importLocalData: vi.fn(async () => undefined),
}))

const documentOf = (preferences: Record<string, string>) =>
  JSON.stringify({ format: 'leerio-backup', version: 1, created: '2026-12-02', preferences, data: {} })

describe('portable backup', () => {
  beforeEach(() => localStorage.clear())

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

  it('rejects invalid positions before modifying the library', async () => {
    await expect(restoreBackup(documentOf({ leerio_pos_a: '{"track_index":-1,"position":0}' }))).rejects.toThrow()
    expect(localStorage.length).toBe(0)
  })
})
