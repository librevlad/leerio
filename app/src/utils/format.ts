/**
 * Format file size in bytes to human-readable string.
 * Uses KB / MB / GB with consistent decimal places.
 */
export function formatSize(bytes: number, t: (key: string) => string): string {
  if (!isFinite(bytes) || bytes < 0) bytes = 0
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' ' + t('common.kb')
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' ' + t('common.mb')
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' ' + t('common.gb')
}

/**
 * Format megabytes to human-readable string (e.g. 286.15 → "286.1 МБ" or "1.2 ГБ").
 */
export function formatSizeMB(mb: number, t: (key: string) => string): string {
  if (!isFinite(mb) || mb < 0) mb = 0
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' ' + t('common.gb')
  return mb.toFixed(1) + ' ' + t('common.mb')
}

/**
 * Format remaining listening time from total hours and progress percentage.
 */
export function formatRemaining(totalHours: number, progress: number, t: (key: string) => string): string {
  if (!isFinite(totalHours) || totalHours < 0) totalHours = 0
  if (!isFinite(progress)) progress = 0
  const remaining = totalHours * (1 - Math.min(100, Math.max(0, progress)) / 100)
  if (remaining < 1 / 60) return `< 1 ${t('common.unitMin')}`
  return formatLength(remaining * 3600, t)
}

/** How long it sounds: 45 min, 2h, 1h 5m */
export function formatLength(seconds: number, t: (key: string) => string): string {
  const totalMinutes = Math.round(seconds / 60)
  if (totalMinutes < 60) return `${totalMinutes} ${t('common.unitMin')}`
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return m > 0 ? `${h}${t('common.unitH')} ${m}${t('common.unitM')}` : `${h}${t('common.unitH')}`
}

/** Playback time: 1:05, past an hour 1:01:01. */
export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) return '0:00'
  const total = Math.floor(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/**
 * Chapter name for a track's file: the number in "05.mp3" is the chapter's own number, wherever
 * the file stands in the list; any other name is shown without its extension.
 */
export function trackDisplayName(
  filename: string,
  index: number,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const name = filename.replace(/\.\w+$/, '')
  if (!name) return t('book.chapterN', { n: index + 1 })
  return /^\d{1,4}$/.test(name) ? t('book.chapterN', { n: Number(name) }) : name
}

/** First letter or digit of a title, upper-cased — the placeholder cover for books without art. */
export function titleInitial(title: string): string {
  return (title.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()
}
