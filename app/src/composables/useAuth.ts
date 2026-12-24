import { ref, computed, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import type { User } from '../types'
import { apiUrl } from '../api'
import { STORAGE } from '../constants/storage'
import { setSessionAccount } from '../utils/sessionAccount'
import { claimAccountData } from './useAccountData'

const user = ref<User | null>(null)
const loading = ref(true)
const checked = ref(false)
// Did the server answer the auth check at all (even 401)? false = no server / offline:
// server-only UI (catalog, sign in) is hidden in the APK instead of showing dead screens
// APK starts as "not yet" so server tabs appear when the server answers instead of flashing away
const serverReachable = ref(!Capacitor.isNativePlatform())
let checkPromise: Promise<boolean> | null = null
let checkAbort: AbortController | null = null
const AUTH_TIMEOUT_MS = 5_000

watch(user, (value) => setSessionAccount(value?.user_id ?? null), { flush: 'sync' })

/** True once a sign-in replaced another person's data: screens in memory must be reopened */
let replacedAnother = false

async function signIn(data: User): Promise<User> {
  // Before `user` changes: everything that syncs or saves waits for it
  if (await claimAccountData(data.user_id)) replacedAnother = true
  user.value = data
  checked.value = true
  loading.value = false
  try {
    localStorage.setItem(STORAGE.USER, JSON.stringify(data))
  } catch {
    /* full */
  }
  return data
}

export function useAuth() {
  const isLoggedIn = computed(() => !!user.value)
  const isGuest = computed(() => !user.value)
  const isAdmin = computed(() => user.value?.role === 'admin')

  async function checkAuth(): Promise<boolean> {
    if (checked.value) return !!user.value
    if (checkPromise) return checkPromise
    checkAbort = new AbortController()
    const controller = checkAbort
    // Flaky network (car, metro) must not hold the whole UI: after the timeout, act as offline
    const timeout = setTimeout(
      () => controller.abort(new DOMException('Auth check timed out', 'TimeoutError')),
      AUTH_TIMEOUT_MS,
    )
    checkPromise = (async () => {
      loading.value = true
      try {
        const res = await fetch(apiUrl('/auth/me'), {
          credentials: 'include',
          signal: controller.signal,
        })
        if (checkAbort !== controller) return !!user.value
        serverReachable.value = true
        if (res.ok) {
          const data = await res.json()
          if (checkAbort !== controller) return !!user.value
          await claimAccountData(data.user_id)
          if (checkAbort !== controller) return !!user.value
          user.value = data
          try {
            localStorage.setItem(STORAGE.USER, JSON.stringify(user.value))
          } catch {
            /* full */
          }
          return true
        }
        if (res.status === 401 || res.status === 403) {
          user.value = null
          localStorage.removeItem(STORAGE.USER)
          return false
        }
        throw new Error('Authentication unavailable')
      } catch {
        if (checkAbort !== controller) return !!user.value
        serverReachable.value = false
        // Offline — try cached user
        try {
          const cached = localStorage.getItem(STORAGE.USER)
          if (cached) {
            user.value = JSON.parse(cached)
            return true
          }
        } catch {
          /* parse error */
        }
        if (!user.value) {
          user.value = null
        }
        return false
      } finally {
        clearTimeout(timeout)
        if (checkAbort === controller) {
          loading.value = false
          checked.value = true
          checkPromise = null
          checkAbort = null
        }
      }
    })()
    return checkPromise
  }

  function cancelPendingCheck() {
    if (checkAbort) {
      checkAbort.abort()
      checkAbort = null
    }
    checkPromise = null
  }

  async function loginWithGoogle(idToken: string): Promise<User> {
    cancelPendingCheck()
    const res = await fetch(apiUrl('/auth/google'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ id_token: idToken }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      let detail = text
      try {
        const json = JSON.parse(text)
        if (json.detail) detail = json.detail
      } catch {
        /* not JSON */
      }
      throw new Error(`${res.status}: ${detail}`)
    }
    return signIn(await res.json())
  }

  async function loginWithPassword(email: string, password: string): Promise<User> {
    cancelPendingCheck()
    const res = await fetch(apiUrl('/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      let detail = text
      try {
        const json = JSON.parse(text)
        if (json.detail) detail = json.detail
      } catch {
        /* not JSON */
      }
      throw new Error(`${res.status}: ${detail}`)
    }
    return signIn(await res.json())
  }

  /** Leaves a guest on this device. The caller reopens the app: screens still hold the person's books. */
  async function logout() {
    cancelPendingCheck()
    // Storage refused: the data stays marked as this person's, and the next sign-in puts it aside first
    await claimAccountData('').catch((e) => console.warn('[account] data not put aside:', e))
    try {
      await fetch(apiUrl('/auth/logout'), { method: 'POST', credentials: 'include' })
    } catch {
      /* network error — still clear local state */
    }
    user.value = null
    checked.value = false
    loading.value = false
    localStorage.removeItem(STORAGE.USER)
  }

  async function register(name: string, email: string, password: string): Promise<void> {
    const res = await fetch(apiUrl('/auth/register'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ name, email, password }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      let detail = text
      try {
        const json = JSON.parse(text)
        if (json.detail) detail = json.detail
      } catch {
        /* not JSON */
      }
      throw new Error(`${res.status}: ${detail}`)
    }
  }

  async function verifyEmail(email: string, code: string): Promise<User> {
    cancelPendingCheck()
    const res = await fetch(apiUrl('/auth/verify-email'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, code }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      let detail = text
      try {
        const json = JSON.parse(text)
        if (json.detail) detail = json.detail
      } catch {
        /* not JSON */
      }
      throw new Error(`${res.status}: ${detail}`)
    }
    return signIn(await res.json())
  }

  async function forgotPassword(email: string): Promise<void> {
    const res = await fetch(apiUrl('/auth/forgot-password'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      throw new Error(text)
    }
  }

  async function resetPassword(email: string, code: string, password: string): Promise<void> {
    const res = await fetch(apiUrl('/auth/reset-password'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, code, password }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      let detail = text
      try {
        const json = JSON.parse(text)
        if (json.detail) detail = json.detail
      } catch {
        /* not JSON */
      }
      throw new Error(`${res.status}: ${detail}`)
    }
  }

  async function deletionRequest(action: 'status' | 'code' | 'confirm', code?: string): Promise<boolean> {
    if (!user.value) throw new Error('Sign in required')
    const suffix = action === 'status' ? '' : `/${action}`
    const res = await fetch(apiUrl(`/auth/deletion${suffix}`), {
      method: action === 'status' ? 'GET' : 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Leerio-Account': user.value.user_id },
      body: action === 'confirm' ? JSON.stringify({ code }) : undefined,
    })
    if (!res.ok) throw new Error('Deletion request failed')
    return (await res.json()).pending === true
  }

  /** Open the next screen after a sign-in; from scratch when the data on the device changed hands. */
  function continueTo(path: string, push: (path: string) => unknown) {
    if (replacedAnother) window.location.assign(path)
    else push(path)
  }

  return {
    continueTo,
    deletionRequest,
    user,
    loading,
    serverReachable,
    isLoggedIn,
    isGuest,
    isAdmin,
    checkAuth,
    loginWithGoogle,
    loginWithPassword,
    logout,
    register,
    verifyEmail,
    forgotPassword,
    resetPassword,
  }
}
