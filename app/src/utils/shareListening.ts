import { Capacitor, registerPlugin } from '@capacitor/core'
import { apiUrl } from '../api'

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

type ShareResult = 'shared' | 'queued' | 'delivered'

async function jarvisRequest(path: string, options: RequestInit = {}): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)
  try {
    return await fetch(apiUrl('/integrations/jarvis' + path), {
      credentials: 'include',
      ...options,
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timeout)
  }
}

/** Optional integration capability; missing, disabled and offline endpoints are indistinguishable. */
export async function directJarvisAvailable(): Promise<boolean> {
  try {
    const response = await jarvisRequest('/status')
    return response.ok && (await response.json()).enabled === true
  } catch {
    return false
  }
}

/** Export a user-authored bookmark, not a guessed transcript or an audio file. */
export async function shareListening(
  value: ListeningNote,
  destination: 'share' | 'jarvis' = 'share',
): Promise<ShareResult> {
  if (destination === 'jarvis') {
    if (!(await directJarvisAvailable())) throw new Error('JARVIS integration unavailable')
    const response = await jarvisRequest('/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: listeningMarkdown(value) }),
    })
    // A timed-out POST may have succeeded. Do not fall back and risk sending a duplicate.
    if (!response.ok) throw new Error('JARVIS delivery failed')
    const result = await response.json()
    if (result.state !== 'queued' && result.state !== 'delivered') throw new Error('Invalid JARVIS response')
    return result.state
  }
  const text = listeningMarkdown(value)
  if (Capacitor.isNativePlatform()) {
    await native.share({ text })
  } else if (navigator.share) {
    await navigator.share({ text })
  } else {
    await navigator.clipboard.writeText(text)
  }
  return 'shared'
}
