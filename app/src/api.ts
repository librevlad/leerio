import { Capacitor } from '@capacitor/core'
import { APP_URL } from './config'
import { useNetwork } from './composables/useNetwork'
import { useOfflineCache } from './composables/useOfflineCache'
import { useOfflineQueue } from './composables/useOfflineQueue'
import { ApiError, toApiError } from './utils/apiError'
import { accountHeader, withinSession } from './utils/sessionAccount'

const API_BASE = Capacitor.isNativePlatform() ? `${APP_URL}/api` : '/api'

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`
}

/** A server that took the question and keeps silent is no better than none */
const READ_TIMEOUT_MS = 20_000
/** By then the answer from last time is shown */
const PATIENCE_MS = 4_000

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  return withinSession(async (sessionEnd) => {
    // What was read is of no use to the next person; what is being saved may still arrive
    const reading = options?.method ? undefined : new AbortController()
    sessionEnd.addEventListener('abort', () => reading?.abort(), { once: true })
    const timeout = setTimeout(() => reading?.abort(new DOMException('No answer', 'TimeoutError')), READ_TIMEOUT_MS)
    try {
      const res = await fetch(apiUrl(path), {
        headers: { 'Content-Type': 'application/json', ...accountHeader() },
        credentials: 'include',
        signal: reading?.signal,
        ...options,
      })
      // 401 never redirects: guests use the app without an account
      if (!res.ok) throw await toApiError(res)
      try {
        return await res.json()
      } catch (e) {
        if (reading?.signal.aborted) throw e
        throw new ApiError(res.status, 'Invalid JSON response')
      }
    } finally {
      clearTimeout(timeout)
    }
  })
}

async function requestFormData<T>(path: string, formData: FormData): Promise<T> {
  return withinSession(async () => {
    const res = await fetch(apiUrl(path), {
      method: 'POST',
      headers: accountHeader(),
      credentials: 'include',
      body: formData,
    })
    if (!res.ok) throw await toApiError(res)
    return res.json()
  })
}

// Cacheable GET paths (prefix match)
const CACHEABLE = ['/books', '/dashboard', '/config/constants']

function cacheKey(path: string): string {
  return path.replace(/[^a-zA-Z0-9_/-]/g, '_')
}

function get<T>(path: string): Promise<T> {
  const { isOnline } = useNetwork()
  const cache = useOfflineCache()
  const key = cacheKey(path)
  const isCacheable = !path.endsWith('/playback') && CACHEABLE.some((p) => path.startsWith(p))

  if (!isOnline.value && isCacheable) {
    const cached = cache.get<T>(key)
    if (cached !== null) return Promise.resolve(cached)
  }

  const answer = request<T>(path).then((data) => {
    if (isCacheable) cache.set(key, data)
    return data
  })
  const cached = isCacheable ? cache.get<T>(key) : null
  if (cached === null) return answer
  return Promise.race([answer, new Promise<T>((resolve) => setTimeout(resolve, PATIENCE_MS, cached))])
}

function post<T>(path: string, body?: unknown): Promise<T> {
  const { isOnline } = useNetwork()
  const queue = useOfflineQueue()

  if (!isOnline.value) {
    queue.enqueue('POST', apiUrl(path), body)
    return Promise.resolve({ ok: true } as T)
  }
  return request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined })
}

/** `updated`: when the server wrote it; absent in answers of earlier versions */
interface Saved {
  ok: boolean
  updated?: string
}

/** For what is kept on the device and synced from there: only an answer of the server counts */
function save<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  useOfflineQueue().forget(apiUrl(path)) // left by an earlier version
  return request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
}

function put<T>(path: string, body: unknown): Promise<T> {
  const { isOnline } = useNetwork()
  const queue = useOfflineQueue()

  if (!isOnline.value) {
    queue.enqueue('PUT', apiUrl(path), body)
    return Promise.resolve({ ok: true } as T)
  }
  queue.forget(apiUrl(path))
  return request<T>(path, { method: 'PUT', body: JSON.stringify(body) }).catch((error: unknown) => {
    // A link can fail while navigator.onLine is still true. Playback writes are timestamped and idempotent.
    if (path.endsWith('/playback') && error instanceof TypeError) {
      queue.enqueue('PUT', apiUrl(path), body)
      return { ok: true } as T
    }
    throw error
  })
}

function del<T>(path: string): Promise<T> {
  const { isOnline } = useNetwork()
  const queue = useOfflineQueue()

  if (!isOnline.value) {
    queue.enqueue('DELETE', apiUrl(path))
    return Promise.resolve({ ok: true } as T)
  }
  queue.forget(apiUrl(path))
  return request<T>(path, { method: 'DELETE' })
}

export function audioUrl(bookId: string, trackIndex: number): string {
  return apiUrl(`/audio/${bookId}/${trackIndex}`)
}

export function coverUrl(bookId: string): string {
  return apiUrl(`/books/${bookId}/cover`)
}

export function userBookCoverUrl(slug: string): string {
  return apiUrl(`/user/books/${slug}/cover`)
}

import type {
  DashboardData,
  Book,
  SimilarBook,
  ServerBookmark,
  HistoryEntry,
  AnalyticsData,
  Achievement,
  ServerChange,
  ServerQuote,
  ServerCollection,
  SessionStats,
  Constants,
  Category,
  TrackList,
  PlaybackPosition,
  BookStatusMap,
  User,
  UserBook,
  TTSVoice,
  TTSEngine,
  TTSJob,
  ShelfBook,
  YouTubeResolveResult,
} from './types'

export const api = {
  // Config
  getConstants: () => get<Constants>('/config/constants'),
  getCategories: () => get<Category[]>('/categories'),

  // Dashboard
  getDashboard: () => get<DashboardData>('/dashboard'),
  getRecommendations: () => get<ShelfBook[]>('/recommendations'),

  // Books
  getBooks: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : ''
    return get<Book[]>(`/books${qs}`)
  },
  getBook: (id: string) => get<Book>(`/books/${id}`),
  getSimilar: (id: string) => get<SimilarBook[]>(`/books/${id}/similar`),

  // Audio / Playback
  getBookTracks: (bookId: string) => get<TrackList>(`/books/${bookId}/tracks`),
  getPlaybackPosition: (bookId: string, signal?: AbortSignal) =>
    request<PlaybackPosition>(`/books/${bookId}/playback`, { signal }),
  setPlaybackPosition: (bookId: string, trackIndex: number, position: number, filename = '', updated?: string) =>
    put<{ ok: boolean }>(`/books/${bookId}/playback`, { track_index: trackIndex, position, filename, updated }),

  // History
  getHistory: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : ''
    return get<HistoryEntry[]>(`/history${qs}`)
  },
  getHistoryActions: () => get<string[]>('/history/actions'),
  deleteHistoryEntry: (id: number) => del<{ ok: boolean }>(`/history/${id}`),
  clearHistory: () => del<{ ok: boolean }>('/history'),

  // Notes
  getNote: (bookId: string) => get<{ title: string; text: string }>(`/books/${bookId}/notes`),
  setNote: (bookId: string, text: string) => save<Saved>('PUT', `/books/${bookId}/notes`, { text }),
  deleteNote: (bookId: string) => save<Saved>('DELETE', `/books/${bookId}/notes`),

  // Tags
  getTags: (bookId: string) => get<string[]>(`/books/${bookId}/tags`),
  getAllTags: () => get<string[]>('/tags/all'),
  setTags: (bookId: string, tags: string[]) => save<Saved>('PUT', `/books/${bookId}/tags`, { tags }),

  // Progress
  getAllProgress: () => get<Record<string, { pct: number }>>('/progress'),
  setProgress: (bookId: string, pct: number) => save<Saved>('PUT', `/books/${bookId}/progress`, { pct }),

  // Quotes
  getQuotes: () => get<ServerQuote[]>('/quotes'),
  addQuote: (quote: Omit<ServerQuote, 'id' | 'ts'>) => save<ServerQuote>('POST', '/quotes', quote),
  updateQuote: (quoteId: number, text: string) => save<Saved>('PUT', `/quotes/${quoteId}`, { text }),
  deleteQuote: (quoteId: number) => save<Saved>('DELETE', `/quotes/${quoteId}`),

  // Bulk sync endpoints
  /** Kind → key → when it was changed or deleted; `now` by the same clock */
  getChanges: () => get<{ now: string; changes: Record<string, Record<string, ServerChange>> }>('/user/changes'),
  accountExists: (userId: string) => get<{ exists: boolean }>(`/auth/accounts/${encodeURIComponent(userId)}`),
  getAllBookmarksMap: () => get<Record<string, ServerBookmark[]>>('/user/bookmarks/all'),
  getAllNotesMap: () => get<Record<string, string>>('/user/notes/all'),
  getAllTagsMap: () => get<Record<string, string[]>>('/user/tags/all'),
  getAllRatingsMap: () => get<Record<string, { rating: number; updated: string }>>('/user/ratings/all'),

  // Collections
  getCollections: () => get<ServerCollection[]>('/collections'),
  createCollection: (name: string, books: number[] = [], description = '', uid?: string) =>
    save<Partial<ServerCollection> & { id: number }>('POST', '/collections', { name, books, description, uid }),
  updateCollection: (id: number, name: string, books: number[], description: string) =>
    save<Partial<ServerCollection>>('PUT', `/collections/${id}`, { name, books, description }),
  deleteCollection: (id: number) => save<Saved>('DELETE', `/collections/${id}`),

  // Sessions
  getSessionStats: (days = 7) => get<SessionStats>(`/sessions/stats?days=${days}`),
  startSession: (book: string) => post<{ book: string; start: string }>('/sessions/start', { book }),
  stopSession: (book: string) => post<{ minutes: number }>('/sessions/stop', { book }),

  // User Settings
  getUserSettings: () => get<{ yearly_goal: number; playback_speed: number }>('/user/settings'),
  updateUserSettings: (data: { yearly_goal?: number; playback_speed?: number }) =>
    put<{ yearly_goal: number; playback_speed: number }>('/user/settings', data),
  getStreak: () => get<{ current: number; best: number }>('/user/streak'),

  // Analytics
  getAnalytics: () => get<AnalyticsData>('/analytics'),
  getAchievements: () => get<Achievement[]>('/analytics/achievements'),

  // Bookmarks
  addBookmark: (bookId: string, track: number, time: number, note = '', uid?: string) =>
    save<ServerBookmark>('POST', `/user/bookmarks/${bookId}`, { track, time, note, uid }),
  updateBookmark: (bookmarkId: number, note: string) => save<Saved>('PUT', `/user/bookmarks/${bookmarkId}`, { note }),
  removeBookmark: (bookmarkId: number) => save<Saved>('DELETE', `/user/bookmarks/${bookmarkId}`),

  // Book Status (per-user)
  getAllBookStatuses: () => get<BookStatusMap>('/user/book-status'),
  setBookStatus: (bookId: string, status: string) => save<Saved>('PUT', `/user/book-status/${bookId}`, { status }),
  removeBookStatus: (bookId: string) => save<Saved>('DELETE', `/user/book-status/${bookId}`),

  // Rating
  setRating: (bookId: string, rating: number) => save<Saved>('PUT', `/user/rating/${bookId}`, { rating }),

  // Auth
  logout: () => post<{ ok: boolean }>('/auth/logout'),

  // Past the offline queue: it keeps what it sends in plain sight, and the name comes back in the answer
  updateProfile: (name: string) =>
    request<{ name: string }>('/auth/me', { method: 'PUT', body: JSON.stringify({ name }) }),
  changePassword: (current: string, password: string) =>
    request<{ ok: boolean }>('/auth/password', { method: 'PUT', body: JSON.stringify({ current, password }) }),

  requestEmailChange: (email: string, password: string) =>
    request<{ ok: boolean }>('/auth/email/code', { method: 'POST', body: JSON.stringify({ email, password }) }),
  confirmEmailChange: (email: string, code: string) =>
    request<{ email: string }>('/auth/email/confirm', { method: 'POST', body: JSON.stringify({ email, code }) }),
  checkResetCode: (email: string, code: string) =>
    request<{ ok: boolean }>('/auth/reset-password/check', { method: 'POST', body: JSON.stringify({ email, code }) }),

  // Auth registration
  register: (name: string, email: string, password: string) =>
    post<{ ok: boolean }>('/auth/register', { name, email, password }),
  verifyEmail: (email: string, code: string) => post<User>('/auth/verify-email', { email, code }),
  forgotPassword: (email: string) => post<{ ok: boolean }>('/auth/forgot-password', { email }),
  resetPassword: (email: string, code: string, password: string) =>
    post<{ ok: boolean }>('/auth/reset-password', { email, code, password }),

  // User Books (personal library)
  getUserBooks: () => get<UserBook[]>('/user/books'),
  getPaymentPlan: () => get<{ price_id: string; client_token: string; free_limit: number }>('/payments/plan'),

  uploadBook: (formData: FormData) => requestFormData<UserBook>('/user/books', formData),
  getUserBook: (slug: string) => get<UserBook>(`/user/books/${slug}`),
  updateUserBook: (slug: string, title: string, author: string) =>
    put<{ ok: boolean }>(`/user/books/${slug}`, { title, author }),
  updateOwnedBook: (bookId: string, title: string, author: string) =>
    put<{ ok: boolean }>(`/books/${bookId}`, { title, author }),
  deleteUserBook: (slug: string) => del<{ ok: boolean }>(`/user/books/${slug}`),
  deleteOwnedBook: (bookId: string) => del<{ ok: boolean }>(`/books/${bookId}`),
  getUserBookTracks: (slug: string) => get<TrackList>(`/user/books/${slug}/tracks`),

  // TTS
  getTTSEngines: () => get<TTSEngine[]>('/tts/engines'),
  getTTSVoices: (engine?: string) => get<TTSVoice[]>(engine ? `/tts/voices?engine=${engine}` : '/tts/voices'),
  startTTSConversion: (formData: FormData) => requestFormData<TTSJob>('/tts/convert', formData),
  getTTSJobs: () => get<TTSJob[]>('/tts/jobs'),
  getTTSJob: (jobId: string) => get<TTSJob>(`/tts/jobs/${jobId}`),

  // YouTube
  youtubeResolve: (url: string) => post<YouTubeResolveResult>('/youtube/resolve', { url }),
  youtubeStreamUrl: (videoId: string): string => apiUrl(`/youtube/stream/${videoId}`),

  // Cloud sync (local → server)
  cloudSyncBook: (formData: FormData) => requestFormData<{ id: string }>('/user/books/cloud-sync', formData),
}
