import { Capacitor, registerPlugin } from '@capacitor/core'

const native = registerPlugin<{ share(opts: { text: string }): Promise<void> }>('ListeningShare')

export interface ListeningNote {
  title: string
  author: string
  chapter: string
  seconds: number
  note?: string
}

export function listeningMarkdown(value: ListeningNote): string {
  const sec = Math.max(0, Math.floor(Number.isFinite(value.seconds) ? value.seconds : 0))
  const time = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
  return [`**${value.title}**`, value.author, `${value.chapter} · ${time}`, value.note?.trim(), '— Leerio']
    .filter(Boolean)
    .join('\n')
}

/** JARVIS gateway treats the leading + as a literal Inbox capture, without a model call. */
export function jarvisCapture(value: ListeningNote): string {
  return '+ ' + listeningMarkdown(value)
}

/** Export a user-authored bookmark, not a guessed transcript or an audio file. */
export async function shareListening(value: ListeningNote, destination: 'share' | 'jarvis' = 'share'): Promise<void> {
  const text = destination === 'jarvis' ? jarvisCapture(value) : listeningMarkdown(value)
  if (Capacitor.isNativePlatform()) {
    await native.share({ text })
  } else if (navigator.share) {
    await navigator.share({ text })
  } else {
    await navigator.clipboard.writeText(text)
  }
}
