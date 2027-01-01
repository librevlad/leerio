import { ref, computed } from 'vue'
import { Capacitor } from '@capacitor/core'
import type { User } from '../types'
import { apiUrl } from '../api'
import { STORAGE } from '../constants/storage'
import { exclusive } from '../utils/exclusive'
import { isProtocolMismatch, toApiError } from '../utils/apiError'
import { APP_PROTOCOL, sessionAccount } from '../utils/sessionAccount'
import {
  adoptFormerAccount,
  claimAccountData,
  confirmAccountData,
  finishInterruptedSwitch,
  settleOwner,
} from './useAccountData'
import { onReconnectPermanent } from './useNetwork'
import { useOfflineCache } from './useOfflineCache'

const user = ref<User | null>(null)
const loading = ref(true)
const checked = ref(false)
// Did the server answer the auth check at all (even 401)? false = no server / offline:
// server-only UI (catalog, sign in) is hidden in the APK instead of showing dead screens
// APK starts as "not yet" so server tabs appear when the server answers instead of flashing away
const serverReachable = ref(!Capacitor.isNativePlatform())
const protocolMismatch = ref(false)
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

/** Another person's data was replaced: screens in memory must be reopened */
let replacedAnother = false

/** A sign-out the full storage could not take */
let leaving = false
const signedOut = () => leaving || localStorage.getItem(STORAGE.SIGNED_OUT) !== null

function forgetSignOut() {
  leaving = false
  localStorage.removeItem(STORAGE.SIGNED_OUT)
}

/** Whatever changes the cookie, one at a time: a sign-out still on its way would take the next person's away */
const withCookie = <T>(work: () => Promise<T>, signal?: AbortSignal) => exclusive('leerio-cookie', work, signal)

/**
 * Tell the server about a sign-out it has not heard of. Until it has, its cookie would let the person who
 * left back in, so nothing asks who is signed in. Resolves to whether the server knows.
 */
async function finishSignOut(): Promise<boolean> {
  if (!signedOut()) return true
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS)
  try {
    return await withCookie(async () => {
      if (!signedOut()) return true // someone has signed in meanwhile
      const res = await fetch(apiUrl('/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        signal: controller.signal,
      })
      if (res.ok) forgetSignOut()
      return res.ok
    }, controller.signal)
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}
onReconnectPermanent(() => void finishSignOut())

/** The connection may be gone: then at the next start */
const adoptFormer = ({ email }: User) =>
  adoptFormerAccount(email).catch((e) => console.warn('[account] former account not looked for:', e))

async function signIn(data: User): Promise<User> {
  // Before `user` changes: everything that syncs or saves waits for it
  if (await claimAccountData(data.user_id)) replacedAnother = true
  await adoptFormer(data)
  user.value = data
  protocolMismatch.value = false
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
        if (await finishInterruptedSwitch()) replacedAnother = true
        // Killed before the data of the one who signed out was put aside
        if (signedOut() && sessionAccount() !== '' && (await claimAccountData(''))) replacedAnother = true
        if (!(await finishSignOut())) throw new Error('The sign-out has not reached the server')
        const res = await fetch(apiUrl('/auth/me'), {
          headers: APP_PROTOCOL,
          credentials: 'include',
          signal: controller.signal,
        })
        if (checkAbort !== controller) return !!user.value
        serverReachable.value = true
        protocolMismatch.value = false
        if (res.ok) {
          const data = await res.json()
          if (checkAbort !== controller) return !!user.value
          if (await confirmAccountData(data.user_id)) replacedAnother = true
          await adoptFormer(data)
          if (checkAbort !== controller) return !!user.value
          user.value = data
          rememberUser()
          return true
        }
        if (res.status === 401 || res.status === 403) {
          // The session is over: what the person left waits for their next sign-in
          if (await confirmAccountData('')) replacedAnother = true
          if (checkAbort !== controller) return !!user.value
          user.value = null
          rememberUser()
          return false
        }
        throw await toApiError(res)
      } catch (error) {
        if (checkAbort !== controller) return !!user.value
        protocolMismatch.value = isProtocolMismatch(error)
        serverReachable.value = false
        // Offline: whoever was signed in stays, as long as it is their data that is here
        try {
          await settleOwner()
          const cached = JSON.parse(localStorage.getItem(STORAGE.USER) || 'null') as User | null
          if (cached && !signedOut() && cached.user_id === sessionAccount()) user.value = cached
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
          if (replacedAnother) window.location.reload()
        }
      }
    })()
    return checkPromise
  }

  /** What was changed in the account, as the server has saved it */
  function changeUser(saved: Partial<Pick<User, 'name' | 'email'>>) {
    if (!user.value) return
    user.value = { ...user.value, ...saved }
    rememberUser()
  }
  const setName = (name: string) => changeUser({ name })
  function setEmail(email: string) {
    changeUser({ email })
    localStorage.setItem(STORAGE.DATA_EMAIL, email)
  }

  function cancelPendingCheck() {
    if (checkAbort) {
      checkAbort.abort()
      checkAbort = null
    }
    checkPromise = null
  }

  const post = (path: string, body: unknown) =>
    fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...APP_PROTOCOL },
      credentials: 'include',
      body: JSON.stringify(body),
    }).then(async (res) => {
      if (!res.ok) throw await toApiError(res)
      return res
    })

  /** Every way in: the server's answer is the person and their cookie */
  async function signInBy(path: string, body: unknown): Promise<User> {
    cancelPendingCheck()
    const person = await withCookie(async () => {
      const res = await post(path, body)
      forgetSignOut() // the cookie is this person's now
      return (await res.json()) as User
    })
    return signIn(person)
  }

  const loginWithGoogle = (idToken: string) => signInBy('/auth/google', { id_token: idToken })
  const loginWithPassword = (email: string, password: string) => signInBy('/auth/login', { email, password })
  const verifyEmail = (email: string, code: string) => signInBy('/auth/verify-email', { email, code })
  const resetPassword = (email: string, code: string, password: string) =>
    signInBy('/auth/reset-password', { email, code, password })

  async function register(name: string, email: string, password: string): Promise<void> {
    await post('/auth/register', { name, email, password })
  }

  async function forgotPassword(email: string): Promise<void> {
    await post('/auth/forgot-password', { email })
  }

  /** Leaves a guest on this device. The caller reopens the app: screens still hold the person's books. */
  async function logout() {
    cancelPendingCheck()
    useOfflineCache().clear() // makes room in a full storage; these answers are the leaving person's anyway
    try {
      localStorage.setItem(STORAGE.SIGNED_OUT, '1')
    } catch {
      leaving = true
    }
    // Storage refused: the data stays marked as this person's, and the next sign-in puts it aside first
    await claimAccountData('').catch((e) => console.warn('[account] data not put aside:', e))
    user.value = null
    rememberUser()
    checked.value = false
    loading.value = false
    await finishSignOut()
  }

  async function deletionRequest(action: 'status' | 'code' | 'confirm' | 'withdraw', code?: string): Promise<boolean> {
    if (!user.value) throw new Error('Sign in required')
    const method = { status: 'GET', withdraw: 'DELETE', code: 'POST', confirm: 'POST' }[action]
    const suffix = method === 'POST' ? `/${action}` : ''
    const res = await fetch(apiUrl(`/auth/deletion${suffix}`), {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...APP_PROTOCOL, 'X-Leerio-Account': user.value.user_id },
      body: action === 'confirm' ? JSON.stringify({ code }) : undefined,
    })
    if (!res.ok) throw await toApiError(res)
    const { pending } = (await res.json()) as { pending?: boolean }
    // Without the address, nothing that is here goes to a new account under it
    if (pending) localStorage.setItem(STORAGE.DATA_EMAIL, '')
    else if (localStorage.getItem(STORAGE.DATA_EMAIL) === '') {
      localStorage.setItem(STORAGE.DATA_EMAIL, user.value.email)
    }
    return pending === true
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
    setEmail,
    loading,
    serverReachable,
    protocolMismatch,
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
