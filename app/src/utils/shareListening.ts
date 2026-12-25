import { Capacitor, registerPlugin } from '@capacitor/core'

const native = registerPlugin<{ share(opts: { text: string }): Promise<void> }>('ListeningShare')

export interface ListeningNote {
  title: string
  author: string
  chapter: string
  seconds?: number
  note?: string
}

export function listeningText(value: ListeningNote): string {
  const sec = Math.max(0, Math.floor(value.seconds ?? 0))
  const time = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
  const position = [value.chapter, value.seconds !== undefined && Number.isFinite(value.seconds) ? time : '']
    .filter(Boolean)
    .join(' · ')
  return [value.title, value.author, position, value.note?.trim(), '— Leerio'].filter(Boolean).join('\n')
}

/** Share a user-authored bookmark; never contact any integration or server. Closing the system sheet is no failure. */
export async function shareListening(value: ListeningNote): Promise<void> {
  const text = listeningText(value)
  if (Capacitor.isNativePlatform()) {
    await native.share({ text })
  } else if (navigator.share) {
    await navigator.share({ text }).catch((e: unknown) => {
      if (!(e instanceof DOMException && e.name === 'AbortError')) throw e
    })
  } else {
    await navigator.clipboard.writeText(text)
  }
}
