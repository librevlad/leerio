/**
 * Whose session this window works in. Every request names it, and the server refuses a request
 * whose cookie already belongs to someone else (another tab signed in, a delayed save).
 */
let current: string | null = null

export function setSessionAccount(id: string | null) {
  current = id
}

export function accountHeader(): Record<string, string> {
  return current ? { 'X-Leerio-Account': current } : {}
}
