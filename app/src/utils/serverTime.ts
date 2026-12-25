/** Milliseconds of a time written by the app or by the server, 0 when there is none */
export function timeOf(written: unknown): number {
  const raw = typeof written === 'string' ? written : ''
  // SQLite's own times are UTC, though nothing in them says so
  return Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw) || 0
}
