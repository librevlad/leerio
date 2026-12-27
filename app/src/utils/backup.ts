import { Capacitor, registerPlugin } from '@capacitor/core'
import { useLocalBooks } from '../composables/useLocalBooks'
import {
  exportBooks,
  exportLocalData,
  importLocalData,
  inNumbersOfHere,
  LOCAL as PREFERENCES,
  useLocalData,
  type BackupData,
} from '../composables/useLocalData'
import { STORAGE } from '../constants/storage'
import type { KnownBook } from './bookNumbers'
import { deviceBook } from './deviceBook'
import { portablePlace } from './places'

const MAX_BYTES = 16 * 1024 * 1024
const SETTINGS = new Set<string>([STORAGE.VOLUME, STORAGE.PLAYBACK_RATE, STORAGE.LOCALE, STORAGE.LAST_PLAYED])
const DOMAINS = new Set([
  'statuses',
  'progress',
  'positions',
  'bookmarks',
  'notes',
  'tags',
  'ratings',
  'quotes',
  'collections',
  'settings',
])

interface Backup {
  format: 'leerio-backup'
  version: 1
  created: string
  preferences: Record<string, string>
  data: BackupData
  /** Books added from files: their sound does not fit in, what is written about them needs their names */
  books?: FileBook[]
  /** Books of the catalog: another server may know them by other numbers */
  catalog?: KnownBook[]
}

interface FileBook {
  id: string
  title: string
  author: string
}

const native = registerPlugin<{
  save(options: { name: string; json: string }): Promise<{ saved: boolean }>
}>('LeerioBackup')

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function keySafe(key: string): boolean {
  return key.length > 0 && key.length <= 4096 && !['__proto__', 'constructor', 'prototype'].includes(key)
}

function pathSafe(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    /^(Audiobooks|Download|Music)\//.test(path) &&
    !path.includes('\\') &&
    !path.includes('\u0000') &&
    !path.split('/').some((part) => !part || part === '.' || part === '..')
  )
}

function validPosition(value: unknown): boolean {
  return (
    object(value) &&
    typeof value.track_index === 'number' &&
    Number.isInteger(value.track_index) &&
    value.track_index >= 0 &&
    typeof value.position === 'number' &&
    Number.isFinite(value.position) &&
    value.position >= 0
  )
}

function validBooks(value: unknown): boolean {
  return (
    object(value) &&
    Object.entries(value).every(
      ([id, book]) =>
        keySafe(id) &&
        id.startsWith('fs:') &&
        object(book) &&
        book.id === id &&
        typeof book.title === 'string' &&
        typeof book.author === 'string' &&
        pathSafe(book.folderPath) &&
        Array.isArray(book.tracks) &&
        book.tracks.length > 0 &&
        book.tracks.every(
          (track: unknown) =>
            object(track) &&
            pathSafe(track.path) &&
            (track.path === book.folderPath || track.path.startsWith(book.folderPath + '/')) &&
            typeof track.filename === 'string' &&
            typeof track.duration === 'number' &&
            Number.isFinite(track.duration) &&
            typeof track.index === 'number' &&
            Number.isInteger(track.index),
        ),
    )
  )
}

function validFileBook(value: unknown): boolean {
  return (
    object(value) &&
    typeof value.id === 'string' &&
    keySafe(value.id) &&
    value.id.startsWith('lb:') &&
    typeof value.title === 'string' &&
    typeof value.author === 'string'
  )
}

const validCatalogBook = (value: unknown) =>
  object(value) && [value.id, value.folder, value.title, value.author].every((field) => typeof field === 'string')

function allowedPreference(key: string, value: string): boolean {
  if (key.startsWith(STORAGE.BOOK_RATE_PREFIX)) return Number(value) >= 0.25 && Number(value) <= 4
  if (key === STORAGE.SMART_REWIND) return value === 'true' || value === 'false'
  if (key === STORAGE.FS_BOOKS) return validBooks(JSON.parse(value))
  if (key.startsWith(STORAGE.POSITION_PREFIX)) return validPosition(JSON.parse(value))
  if (!SETTINGS.has(key)) return false
  if (key === STORAGE.VOLUME || key === STORAGE.PLAYBACK_RATE) return Number.isFinite(Number(value))
  if (key === STORAGE.LOCALE) return ['en', 'ru', 'uk'].includes(value)
  const last: unknown = JSON.parse(value)
  return object(last) && typeof last.id === 'string'
}

const portablePreference = (key: string, value: string) =>
  key.startsWith(STORAGE.POSITION_PREFIX) ? JSON.stringify(portablePlace(JSON.parse(value))) : value

function validEntry(domain: string, value: unknown): boolean {
  if (domain === 'positions') return validPosition(value)
  if (domain === 'progress' || domain === 'ratings') return typeof value === 'number' && Number.isFinite(value)
  if (domain === 'notes') return typeof value === 'string'
  if (domain === 'tags') return Array.isArray(value) && value.every((v) => typeof v === 'string')
  if (domain === 'bookmarks') return Array.isArray(value) && value.every(object)
  if (domain === 'quotes') return object(value) && typeof value.text === 'string'
  if (domain === 'collections') return object(value) && typeof value.name === 'string' && Array.isArray(value.books)
  return object(value)
}

/** Validate the entire document before touching any user data. No credentials, tokens, cache or billing. */
export function parseBackup(json: string): Backup {
  if (new TextEncoder().encode(json).length > MAX_BYTES) throw new Error('Backup too large')
  const raw: unknown = JSON.parse(json)
  if (
    !object(raw) ||
    raw.format !== 'leerio-backup' ||
    raw.version !== 1 ||
    typeof raw.created !== 'string' ||
    !object(raw.preferences) ||
    !object(raw.data) ||
    (raw.books !== undefined && !(Array.isArray(raw.books) && raw.books.every(validFileBook))) ||
    (raw.catalog !== undefined && !(Array.isArray(raw.catalog) && raw.catalog.every(validCatalogBook)))
  ) {
    throw new Error('Unsupported backup')
  }
  for (const [key, value] of Object.entries(raw.preferences)) {
    if (typeof value !== 'string' || !keySafe(key) || !allowedPreference(key, value))
      throw new Error('Invalid preference')
  }
  for (const [domain, rows] of Object.entries(raw.data)) {
    if (
      !DOMAINS.has(domain) ||
      !Array.isArray(rows) ||
      !rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === 2 &&
          typeof row[0] === 'string' &&
          keySafe(row[0]) &&
          validEntry(domain, row[1]),
      )
    ) {
      throw new Error('Invalid backup data')
    }
  }
  return raw as unknown as Backup
}

/** Those on the device, and those known from a backup restored before */
async function fileBooks(): Promise<FileBook[]> {
  const known = (await useLocalData().getKnownBooks()).filter((book) => book.id.startsWith('lb:'))
  const books = [...known, ...useLocalBooks().localBooks.value]
  return [...new Map(books.map(({ id, title, author }) => [id, { id, title, author }])).values()]
}

export async function createBackup(): Promise<string> {
  const preferences: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key) continue
    const value = localStorage.getItem(key)
    if (value === null) continue
    try {
      if (allowedPreference(key, value)) preferences[key] = portablePreference(key, value)
    } catch {
      // A damaged optional preference must not prevent export of the rest.
    }
  }
  const payload: Backup = {
    format: 'leerio-backup',
    version: 1,
    created: new Date().toISOString(),
    preferences,
    data: await exportLocalData(),
    books: await fileBooks(),
    catalog: await exportBooks(),
  }
  const json = JSON.stringify(payload)
  parseBackup(json)
  return json
}

export async function restoreBackup(json: string): Promise<void> {
  const backup = parseBackup(json)
  const { [PREFERENCES]: preferences = [], ...data } = await inNumbersOfHere(
    { ...backup.data, [PREFERENCES]: Object.entries(backup.preferences) },
    backup.catalog ?? [],
  )
  await importLocalData(data)
  const { rememberBook } = useLocalData()
  const { getLocalBook } = useLocalBooks()
  for (const book of backup.books ?? [])
    if (!getLocalBook(book.id)) await rememberBook(deviceBook({ ...book, tracks: [] }))
  for (const [key, value] of preferences as [string, string][]) {
    if (key === STORAGE.FS_BOOKS) {
      const current = JSON.parse(localStorage.getItem(key) || '{}')
      const imported = JSON.parse(value) as Record<string, Record<string, unknown>>
      // A file identity is device-local evidence; imported books must be re-identified.
      for (const book of Object.values(imported)) delete book.edition
      localStorage.setItem(key, JSON.stringify({ ...imported, ...current }))
    } else if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, portablePreference(key, value))
    }
  }
}

export async function saveBackup(): Promise<boolean> {
  const json = await createBackup()
  const name = `leerio-backup-${new Date().toISOString().slice(0, 10)}.json`
  if (Capacitor.isNativePlatform()) return (await native.save({ name, json })).saved
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}
