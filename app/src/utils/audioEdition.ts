import { Capacitor, registerPlugin } from '@capacitor/core'
import type { AudioEdition, FsBookMeta } from '../types'

const native = registerPlugin<{
  fingerprint(opts: { paths: string[] }): Promise<AudioEdition>
  validate(opts: { files: AudioEdition['files'] }): Promise<{ valid: boolean }>
}>('AudioIdentity')

export function matchesEdition(book: FsBookMeta, edition: AudioEdition): boolean {
  return (
    /^edition:[a-f0-9]{64}$/.test(edition.id) &&
    Array.isArray(edition.files) &&
    edition.files.length === book.tracks.length &&
    book.tracks.every((track, i) => track.path === edition.files[i]?.path)
  )
}

export async function identifyEdition(book: FsBookMeta): Promise<AudioEdition> {
  const edition = await native.fingerprint({ paths: book.tracks.map((track) => track.path) })
  if (!matchesEdition(book, edition)) throw new Error('Invalid edition')
  return edition
}

export async function validatedEdition(book: FsBookMeta): Promise<string | null> {
  const edition = book.edition
  if (!Capacitor.isNativePlatform() || !edition || !matchesEdition(book, edition)) return null
  try {
    return (await native.validate({ files: edition.files })).valid ? edition.id : null
  } catch {
    return null
  }
}
