import { describe, expect, it, vi } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import i18n from '../i18n'
import DmcaView from './DmcaView.vue'
import LandingView from './LandingView.vue'

vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn(), replace: vi.fn() }) }))
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false), checkAuth: async () => false }) }))
vi.mock('/logo.png', () => ({ default: '/logo.png' }))

const names = /Leerio|DMCA( Notice)?|Android|MP3|M4A|M4B|email|dmca@leerio\.app/g

describe.each([
  ['landing', LandingView],
  ['DMCA', DmcaView],
])('%s', (_, view) => {
  it.each(['ru', 'uk'] as const)('%s: nothing is left in English', (locale) => {
    i18n.global.locale.value = locale
    const w = mount(view, { global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } } })
    expect(w.text().replace(names, '')).not.toMatch(/[a-z]/i)
  })
})
