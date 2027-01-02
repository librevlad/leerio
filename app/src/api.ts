import { Capacitor } from '@capacitor/core'
import { APP_URL } from './config'
import { useNetwork } from './composables/useNetwork'
import { useOfflineCache } from './composables/useOfflineCache'
import { useOfflineQueue } from './composables/useOfflineQueue'
import { ApiError, toApiError } from './utils/apiError'
import { isUploadedBook } from './utils/bookNumbers'
import { byNumbersOfHere, serverHere } from './utils/serverNumbers'
import { appHeaders, withinSession } from './utils/sessionAccount'

const API_BASE = Capacitor.isNativePlatform() ? `${APP_URL}/api` : '/api'

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`
}

/** A server that took the question and keeps silent is no better than none */
const READ_TIMEOUT_MS = 20_000
/** By then the answer from last time is shown */
const PATIENCE_MS = 4_000

/** They are the same whatever numbers books have */
const WITHOUT_NUMBERS = /^\/(auth\/|catalog$)/

function request<T>(path: string, options?: RequestInit): Promise<T> {
  return withinSession((sessionEnd) => {
    const ask = () => send<T>(path, sessionEnd, options)
    return WITHOUT_NUMBERS.test(path) ? ask() : byNumbersOfHere(ask)
  })
}

async function send<T>(path: string, sessionEnd: AbortSignal, options?: RequestInit): Promise<T> {
  // What was read is of no use to the next person; what is being saved may still arrive
  const reading = options?.method ? undefined : new AbortController()
  sessionEnd.addEventListener('abort', () => reading?.abort(), { once: true })
  const timeout = setTimeout(() => reading?.abort(new DOMException('No answer', 'TimeoutError')), READ_TIMEOUT_MS)
  try {
    const res = await fetch(apiUrl(path), {
      headers: { 'Content-Type': 'application/json', ...appHeaders() },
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
}

async function requestFormData<T>(path: string, formData: FormData): Promise<T> {
  return withinSession(async () => {
    const res = await fetch(apiUrl(path), {
      method: 'POST',
      headers: appHeaders(),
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

function put<T>(path: string, body: unknown): Promise<T> {
  const { isOnline } = useNetwork()
  const queue = useOfflineQueue()

  if (!isOnline.value) {
    queue.enqueue('PUT', apiUrl(path), body)
    return Promise.resolve({ ok: true } as T)
  }
  queue.forget(apiUrl(path))
  return request<T>(path, { method: 'PUT', body: JSON.stringify(body) })
}

function del<T>(path: string): Promise<T> {
  const { isOnline } = useNetwork()
  const queue = useOfflineQueue()

  if (!isOnline.value) {
    queue.enqueue('DELETE', apiUrl(path))
    return Promise.resolve({ ok: true } as T)
  }
  queue.forget(apiUrl(path))
  return request<T>(path, { method: 'DELETE' }).catch((error: unknown) => {
    // A link can fail while navigator.onLine is still true. A place may be deleted twice.
    if (!path.endsWith('/playback') || !(error instanceof TypeError)) throw error
    queue.enqueue('DELETE', apiUrl(path))
    return { ok: true } as T
  })
}

/** The browser asks for sound and covers by itself, without our headers, and keeps them by the address */
const ofServer = () => `?server=${serverHere()?.split('.')[0] ?? ''}`

/** `file`: of the listener's own book, whose chapters may get other numbers while one of them plays */
export function audioUrl(bookId: string, trackIndex: number, file?: string): string {
  const named = file && isUploadedBook(bookId) ? `&file=${encodeURIComponent(file)}` : ''
  return apiUrl(`/audio/${bookId}/${trackIndex}${ofServer()}${named}`)
}

export function coverUrl(bookId: string): string {
  return apiUrl(`/books/${bookId}/cover${ofServer()}`)
}

export function userBookCoverUrl(slug: string): string {
  return apiUrl(`/user/books/${slug}/cover`)
}

import type {
  DashboardData,
  Book,
  BookDetails,
  SimilarBook,
  HistoryEntry,
  AnalyticsData,
  Achievement,
  RecordWrite,
  ServerRecords,
  SessionStats,
  Constants,
  Category,
  TrackList,
  PlaybackPosition,
  Spot,
  User,
  UserBook,
  WriteAnswer,
  TTSVoice,
  TTSEngine,
  TTSJob,
  ShelfBook,
  YouTubeResolveResult,
} from './types'

/** A folder may have any name; the offline queue keeps addresses with the colon as it is */
const placePath = (bookId: string) => `/books/${encodeURIComponent(bookId).replace(/%3A/g, ':')}/playback`

const slugOf = (bookId: string) => bookId.split(':').slice(2).join(':')

function inChosenOrder({ chapters, tracks, ...list }: TrackList): TrackList {
  if (!chapters) return { ...list, tracks }
  return { ...list, tracks: chapters.map(({ track, filename }, index) => ({ ...tracks[track]!, index, filename })) }
}

function byChosenOrder(place: PlaybackPosition): PlaybackPosition {
  const numbered = <T extends Spot>(spot: T): T =>
    spot.chapter === undefined ? spot : { ...spot, track_index: spot.chapter }
  return { ...numbered(place), ...(place.former && { former: numbered(place.former) }) }
}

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
  /** Of the server that answers now, whatever numbers are here */
  getCatalog: () => request<{ server: string; books: Book[] }>('/catalog'),
  getBook: (id: string) => get<Book>(`/books/${id}`),
  getSimilar: (id: string) => get<SimilarBook[]>(`/books/${id}/similar`),

  // Audio / Playback
  getBookTracks: (bookId: string) => get<TrackList>(`/books/${bookId}/tracks`),
  getPlaybackPosition: (bookId: string, signal?: AbortSignal) =>
    request<PlaybackPosition>(placePath(bookId), { signal }).then(byChosenOrder),
  /** Past the offline queue: what was not sent is known by the place itself. The answer is the place that stays. */
  setPlaybackPosition: (bookId: string, place: PlaybackPosition, signal?: AbortSignal) => {
    const { track_index, position, filename = '', updated, seen, heard, by, former } = place
    const chapter = isUploadedBook(bookId) ? track_index : undefined
    const body = { track_index, chapter, position, filename, updated, seen, heard, by, former, now: Date.now() }
    const options = { method: 'PUT', body: JSON.stringify(body), signal }
    return request<PlaybackPosition>(placePath(bookId), options).then(byChosenOrder)
  },

  forgetPlaybackPosition: (bookId: string) => del<{ ok: boolean }>(placePath(bookId)),

  // History
  getHistory: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : ''
    return get<HistoryEntry[]>(`/history${qs}`)
  },
  getHistoryActions: () => get<string[]>('/history/actions'),
  deleteHistoryEntry: (id: number) => del<{ ok: boolean }>(`/history/${id}`),
  restoreHistoryEntry: (id: number) => {
    const queue = useOfflineQueue()
    const isUnsent = queue.find(new RegExp(`/history/${id}$`)).length > 0
    // The deletion that still waits must not come after this
    queue.forget(apiUrl(`/history/${id}`))
    return put<{ ok: boolean }>(`/history/${id}/restore`, {}).catch((error: unknown) => {
      if (isUnsent && error instanceof ApiError && error.status === 404) return { ok: true }
      throw error
    })
  },
  clearHistory: () => del<{ ok: boolean }>('/history'),

  // Records
  getRecords: (kinds: string[]) =>
    get<ServerRecords>(`/user/records?${new URLSearchParams(kinds.map((kind) => ['kinds', kind]))}`),
  /** Past the offline queue: only an answer of the server counts */
  writeRecords: (body: { server: string; writes: RecordWrite[] }) =>
    request<WriteAnswer[]>('/user/records', { method: 'POST', body: JSON.stringify(body) }),
  /** `deleted`: at its owner's request, so nothing kept of it may come back */
  accountExists: (userId: string) =>
    get<{ exists: boolean; deleted: boolean }>(`/auth/accounts/${encodeURIComponent(userId)}`),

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
  updateUserBook: (bookId: string, details: BookDetails) =>
    put<{ ok: boolean }>(`/user/books/${slugOf(bookId)}`, details),
  /** With the cover or the chapters; the answer is the chapters as they are now */
  editUserBook: (bookId: string, formData: FormData) =>
    requestFormData<TrackList>(`/user/books/${slugOf(bookId)}/edit`, formData).then(inChosenOrder),
  updateOwnedBook: (bookId: string, details: BookDetails) => put<{ ok: boolean }>(`/books/${bookId}`, details),
  deleteUserBook: (slug: string) => del<{ ok: boolean }>(`/user/books/${slug}`),
  deleteOwnedBook: (bookId: string) => del<{ ok: boolean }>(`/books/${bookId}`),
  getUserBookTracks: (bookId: string) => get<TrackList>(`/user/books/${slugOf(bookId)}/tracks`).then(inChosenOrder),

  // TTS
  getTTSEngines: () => get<TTSEngine[]>('/tts/engines'),
  getTTSVoices: (engine?: string) => get<TTSVoice[]>(engine ? `/tts/voices?engine=${engine}` : '/tts/voices'),
  startTTSConversion: (formData: FormData) => requestFormData<TTSJob>('/tts/convert', formData),
  getTTSJobs: () => get<TTSJob[]>('/tts/jobs'),
  getTTSJob: (jobId: string) => get<TTSJob>(`/tts/jobs/${jobId}`),
  /** Past the offline queue: by the time a connection is back the narration may have ended */
  removeTTSJob: (jobId: string) => request<{ ok: boolean }>(`/tts/jobs/${jobId}`, { method: 'DELETE' }),

  // YouTube
  youtubeResolve: (url: string) => post<YouTubeResolveResult>('/youtube/resolve', { url }),
  youtubeStreamUrl: (videoId: string): string => apiUrl(`/youtube/stream/${videoId}`),

  // Cloud sync (local → server)
  cloudSyncBook: (formData: FormData) => requestFormData<UserBook>('/user/books/cloud-sync', formData),
}
