import { describe, it, expect } from 'vitest'
import en from '../i18n/locales/en'
import ru from '../i18n/locales/ru'
import uk from '../i18n/locales/uk'
import { APK_URL } from '../config'

const product = import.meta.glob<string>(
  [
    '../**/*.{vue,ts,css}',
    '!./noSlop.test.ts',
    '../../e2e/**/*.ts',
    '../../android/app/src/**/*.{java,xml}',
    '../../*.{ts,js,html,conf}',
    '../../../{server,scripts,deploy}/**/*.{py,sh,service,caddy}',
    '../../../{landing,docs}/*.{html,md}',
    '../../../*.{md,yml,toml}',
    '../../../.github/**/*.yml',
    '../../../{Makefile,Caddyfile,.env.example}',
  ],
  { query: '?raw', import: 'default', eager: true },
)
const pick = (pattern: RegExp) => Object.fromEntries(Object.entries(product).filter(([file]) => pattern.test(file)))
const views = pick(/\.vue$/)
const landing = pick(/\/landing\/.*\.html$/)

/** Longer than this is an explanation, not a label */
const MAX = 60
const LONG_ALLOWED: Record<string, string> = {
  'login.noServer': 'what broke and what still works',
  'myLibrary.removeFsConfirm': 'consequence of a removal',
  'book.confirmDelete': 'consequence of a deletion',
  'settings.deleteHint': 'consequence of account deletion, required by Google Play',
  'settings.audioFocusHint': 'the switch acts from the next play',
  'settings.backupReload': 'question before a restart',
  'memory.empty': 'the only line of an empty list',
  'narrate.errUnsupported': 'what broke and which files fit',
  'narrate.noVoice': 'what broke and what to do',
  'narrate.err.timeout': 'what broke and what was kept',
  'pro.terms': 'subscription terms, required by Google Play',
  'pro.termsTrial': 'subscription terms, required by Google Play',
}
/** Marketing and legal pages: their own copy, still checked for excuses */
const LONG_PAGES = /(LandingView|DmcaView)\.vue$|landing\/(index|privacy)\.html$/

const EXCUSES =
  /(?<!\p{L})(пока|скоро|временно|потому что|так задумано|это не ошибка|мы не|к сожалению|добро пожаловать|добр(ое|ый) (утро|день|вечер)|поки|незабаром|тимчасово|тому що|ми не|на жаль|ласкаво просимо|coming soon|for now|because|not a bug|unfortunately|good (morning|evening)|плагин|плагін|plugin|API|SDK|TTS|Media3|endpoint)(?!\p{L})/iu

function flatten(node: object, path = ''): [string, string][] {
  return Object.entries(node).flatMap(([key, value]) =>
    typeof value === 'string' ? [[path + key, value] as [string, string]] : flatten(value as object, `${path}${key}.`),
  )
}

/** Text a reader sees in a template: no scripts, comments, tags or {{ expressions }} */
function visibleText(source: string): string[] {
  return source
    .replace(/<(script|style|title)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|\{\{[\s\S]*?\}\}/g, ' ')
    .split(/<(?:"[^"]*"|'[^']*'|[^>"'])*>/)
    .map((text) => text.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

describe('screen text', () => {
  const strings = Object.entries({ en, ru, uk }).flatMap(([locale, tree]) =>
    flatten(tree).map(([key, text]) => ({ key, text, where: `${locale} ${key}: ${text}` })),
  )
  const pages = Object.entries({ ...views, ...landing }).flatMap(([file, source]) =>
    visibleText(source).map((text) => ({ file, text, where: `${file}: ${text}` })),
  )

  it('has no long explanations', () => {
    const long = strings
      .filter(({ key, text }) => !LONG_ALLOWED[key] && text.split('|').some((form) => form.trim().length > MAX))
      .concat(
        pages.filter(({ file, text }) => !LONG_PAGES.test(file) && text.length > MAX).map((p) => ({ ...p, key: '' })),
      )
    expect(long.map((s) => s.where)).toEqual([])
  })

  it('has no excuses, greetings or internal words', () => {
    const legal = /DmcaView|privacy\.html/
    const found = [...strings, ...pages.filter(({ file }) => !legal.test(file))].filter(({ text }) =>
      EXCUSES.test(text),
    )
    expect(found.map((s) => s.where)).toEqual([])
  })
})

describe('personal data stays in settings', () => {
  const PERSONAL: Record<string, RegExp> = {
    'personal mailbox': /[\w.+-]+@(gmail|googlemail|ukr|yandex|mail|outlook|hotmail|icloud|proton\w*)\.\w+/i,
    'path on a personal computer': /(?<![\w])[A-Z]:[\\/]+\w|\/(home|Users)\/[a-z]\w+/,
    'private address':
      /(?<![\d.])(192\.168|10\.\d{1,3}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d./])/,
    'computer name or SSH key': /\w-PC\b|ssh-(ed25519|rsa) AAAA/,
    "owner's name": /(?<!\p{L})(vlad|влад)(?!\p{L})/iu,
  }
  /** The public contact address of the site */
  const allowed = (file: string, kind: string) =>
    kind === 'personal mailbox' && /landing\/(index|privacy)\.html$/.test(file)

  it('is not in the code', () => {
    const found = Object.entries(product).flatMap(([file, source]) =>
      Object.entries(PERSONAL)
        .filter(([kind, pattern]) => pattern.test(source) && !allowed(file, kind))
        .map(([kind]) => `${file}: ${kind}`),
    )
    expect(Object.keys(product).length).toBeGreaterThan(200)
    expect(found).toEqual([])
  })

  it('keeps the product addresses in config.ts', () => {
    const outside = Object.entries(product).filter(
      ([file, source]) =>
        /^\.\.?\//.test(file) &&
        !file.startsWith('../../') &&
        !/config\.ts$/.test(file) &&
        /https?:\/\/[\w.]*leerio\.app|releases\/download/.test(source),
    )
    expect(outside.map(([file]) => file)).toEqual([])
    const apk = Object.values(landing).flatMap((html) => html.match(/https:[^"]+\.apk/g) ?? [])
    expect(new Set(apk)).toEqual(new Set([APK_URL]))
  })
})
