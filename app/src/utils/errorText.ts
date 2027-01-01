import i18n from '../i18n'
import { ApiError, isProtocolMismatch } from './apiError'

type Causes = Partial<Record<number | 'noServer', string>>

const COMMON: Causes = {
  noServer: 'errors.noServer',
  500: 'errors.server',
  503: 'errors.server',
  401: 'errors.signIn',
  403: 'errors.forbidden',
  404: 'errors.notFound',
  413: 'errors.tooLarge',
  426: 'errors.tooOld',
  429: 'errors.tooMany',
}

const SIGN_IN: Causes = { noServer: 'login.noServer', 500: 'login.noServer', 503: 'login.noServer' }

/** The same status means something more exact when it is known what the person was doing */
const ACTIONS = {
  signIn: { ...SIGN_IN, 401: 'login.invalidCredentials' },
  google: { ...SIGN_IN, 401: 'errors.google', 403: 'login.registrationClosed' },
  register: { ...SIGN_IN, 400: 'errors.registerFields', 403: 'login.registrationClosed', 409: 'login.emailExists' },
  password: { 400: 'errors.wrongPassword' },
  email: { 400: 'errors.wrongPassword', 409: 'login.emailExists', 422: 'errors.email', 503: 'errors.mail' },
  emailCode: { 400: 'errors.wrongCode', 409: 'login.emailExists' },
  code: { ...SIGN_IN, 400: 'errors.wrongCode', 403: 'login.registrationClosed', 503: 'errors.mail' },
  editBook: { 409: 'book.changedMeanwhile' },
  youtube: { 400: 'errors.video', 404: 'errors.video', 413: 'errors.videoTooLong' },
} satisfies Record<string, Causes>

function causeOf(e: unknown): number | 'noServer' | undefined {
  // 503: the server is there, a service it needs is not
  if (e instanceof ApiError && e.status === 503) return 503
  if (e instanceof ApiError) return Math.min(e.status, 500)
  // fetch rejects with a TypeError worded differently in every browser
  if (e instanceof TypeError && /fetch|network|load failed/i.test(e.message)) return 'noServer'
  if (e instanceof DOMException && ['AbortError', 'TimeoutError', 'NetworkError'].includes(e.name)) return 'noServer'
  return undefined
}

/** Three short messages, always kept together during the client/server transition. */
export function protocolTransitionText(): string {
  const { t } = i18n.global
  return [t('errors.protocolTransition'), t('errors.protocolLocal'), t('errors.protocolUpdate')].join(' ')
}

/** What the person reads when something failed: never the words of the server or of the browser */
export function errorText(e: unknown, action?: keyof typeof ACTIONS): string {
  const { t } = i18n.global
  if (e instanceof DOMException && e.name === 'QuotaExceededError') return t('errors.noSpace')
  if (isProtocolMismatch(e)) return protocolTransitionText()
  const cause = causeOf(e)
  if (cause === undefined) return t('errors.unknown')
  const causes: Causes = action ? ACTIONS[action] : {}
  return t(causes[cause] ?? COMMON[cause] ?? 'errors.unknown')
}
