import type { Page } from '@playwright/test'

export const BOOK = 'lb:phone-player'

/** Three ten-minute silent chapters in the browser's own storage */
export async function putBookOnDevice(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('leerio_onboarded', '1')
    localStorage.setItem('apk-prompt-dismissed', '1')
  })
  await page.goto('/my-library')
  await page.evaluate(async (id) => {
    const rate = 8000
    const seconds = 600
    const wav = new DataView(new ArrayBuffer(44 + rate * seconds))
    const text = (at: number, s: string) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)))
    text(0, 'RIFF')
    wav.setUint32(4, 36 + rate * seconds, true)
    text(8, 'WAVEfmt ')
    wav.setUint32(16, 16, true)
    wav.setUint16(20, 1, true)
    wav.setUint16(22, 1, true)
    wav.setUint32(24, rate, true)
    wav.setUint32(28, rate, true)
    wav.setUint16(32, 1, true)
    wav.setUint16(34, 8, true)
    text(36, 'data')
    wav.setUint32(40, rate * seconds, true)
    new Uint8Array(wav.buffer, 44).fill(128)
    const blob = new Blob([wav.buffer], { type: 'audio/wav' })

    const chapters = ['01 Вступ.wav', '02 Дитинство.wav', '03 Дорога.wav']
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('leerio_local_audio', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('tracks')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('tracks', 'readwrite')
      chapters.forEach((_, i) => tx.objectStore('tracks').put(blob, `${id}/${i}`))
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    const tracks = chapters.map((filename, index) => ({ index, filename, path: `${id}/${index}`, duration: seconds }))
    localStorage.setItem(
      'leerio_local_books',
      JSON.stringify([{ id, title: 'kobzar_audio_final', author: '', tracks, addedAt: '2026-12-24' }]),
    )
  }, BOOK)
}
