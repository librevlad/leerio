import { ref, computed } from 'vue'
import { Capacitor } from '@capacitor/core'
import type { User } from '../types'
import { apiUrl } from '../api'
import { STORAGE } from '../constants/storage'
import { toApiError } from '../utils/apiError'
import { sessionAccount } from '../utils/sessionAccount'
import { claimAccountData, finishInterruptedSwitch, settleOwner } from './useAccountData'
import { onReconnectPermanent } from './useNetwork'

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

function rememberUser() {
  try {
    if (user.value) localStorage.setItem(STORAGE.USER, JSON.stringify(user.value))
    else localStorage.removeItem(STORAGE.USER)
  } catch {
    /* full */
  }
}

let signingOut: Promise<boolean> | null = null

/**
 * Tell the server about a sign-out it has not heard of. Until it has, its cookie would let the person who
 * left back in, so nothing asks who is signed in. Resolves to whether the server knows.
 */
function finishSignOut(): Promise<boolean> {
  if (localStorage.getItem(STORAGE.SIGNED_OUT) === null) return Promise.resolve(true)
  signingOut ??= (async () => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS)
    try {
      const res = await fetch(apiUrl('/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        signal: controller.signal,
      })
      if (!res.ok) return false
      localStorage.removeItem(STORAGE.SIGNED_OUT)
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timeout)
      signingOut = null
    }
  })()
  return signingOut
}
onReconnectPermanent(() => void finishSignOut())

/** True once a sign-in replaced another person's data: screens in memory must be reopened */
let replacedAnother = false

async function signIn(data: User): Promise<User> {
  localStorage.removeItem(STORAGE.SIGNED_OUT) // the cookie is this person's now
  // Before `user` changes: everything that syncs or saves waits for it
  if (await claimAccountData(data.user_id)) replacedAnother = true
  user.value = data
  checked.value = true
  loading.value = false
  rememberUser()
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
        await finishInterruptedSwitch()
        if (!(await finishSignOut())) throw new Error('The sign-out has not reached the server')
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
          rememberUser()
          return true
        }
        if (res.status === 401 || res.status === 403) {
          await settleOwner()
          user.value = null
          rememberUser()
          return false
        }
        throw new Error('Authentication unavailable')
      } catch {
        if (checkAbort !== controller) return !!user.value
        serverReachable.value = false
        // Offline: whoever was signed in stays, as long as it is their data that is here
        try {
          await settleOwner()
          const cached = JSON.parse(localStorage.getItem(STORAGE.USER) || 'null') as User | null
          if (cached && cached.user_id === sessionAccount()) user.value = cached
        } catch {
          /* parse error */
        }
        return !!user.value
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

  /** The new name of the account, as the server has saved it */
  function setName(name: string) {
    if (!user.value) return
    user.value = { ...user.value, name }
    rememberUser()
  }

  function cancelPendingCheck() {
    if (checkAbort) {
      checkAbort.abort()
      checkAbort = null
    }
    checkPromise = null
  }

  /** A sign-out still on its way would take the new cookie away */
  async function beforeSignIn() {
    cancelPendingCheck()
    await signingOut
  }

  async function loginWithGoogle(idToken: string): Promise<User> {
    await beforeSignIn()
    const res = await fetch(apiUrl('/auth/google'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ id_token: idToken }),
    })
    if (!res.ok) throw await toApiError(res)
    return signIn(await res.json())
  }

  async function loginWithPassword(email: string, password: string): Promise<User> {
    await beforeSignIn()
    const res = await fetch(apiUrl('/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) throw await toApiError(res)
    return signIn(await res.json())
  }

  /** Leaves a guest on this device. The caller reopens the app: screens still hold the person's books. */
  async function logout() {
    cancelPendingCheck()
    localStorage.setItem(STORAGE.SIGNED_OUT, '1')
    // Storage refused: the data stays marked as this person's, and the next sign-in puts it aside first
    await claimAccountData('').catch((e) => console.warn('[account] data not put aside:', e))
    user.value = null
    rememberUser()
    checked.value = false
    loading.value = false
    await finishSignOut()
  }

  async function register(name: string, email: string, password: string): Promise<void> {
    const res = await fetch(apiUrl('/auth/register'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ name, email, password }),
    })
    if (!res.ok) throw await toApiError(res)
  }

  async function verifyEmail(email: string, code: string): Promise<User> {
    await beforeSignIn()
    const res = await fetch(apiUrl('/auth/verify-email'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, code }),
    })
    if (!res.ok) throw await toApiError(res)
    return signIn(await res.json())
  }

  async function forgotPassword(email: string): Promise<void> {
    const res = await fetch(apiUrl('/auth/forgot-password'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email }),
    })
    if (!res.ok) throw await toApiError(res)
  }

  /** The server signs the person in at once */
  async function resetPassword(email: string, code: string, password: string): Promise<User> {
    await beforeSignIn()
    const res = await fetch(apiUrl('/auth/reset-password'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, code, password }),
    })
    if (!res.ok) throw await toApiError(res)
    return signIn(await res.json())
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
    if (!res.ok) throw await toApiError(res)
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
    setName,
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
