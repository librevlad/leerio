import { vi } from 'vitest'

/** Windows of one browser take their turns */
export function shareLocks() {
  const last: Record<string, Promise<unknown>> = {}
  const request = (name: string, _options: object, work: () => Promise<unknown>) => {
    const result = (last[name] ?? Promise.resolve()).then(work)
    last[name] = result.catch(() => {})
    return result
  }
  vi.stubGlobal('navigator', { onLine: true, userAgent: '', locks: { request } })
}
