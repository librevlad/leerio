import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import i18n from '../../i18n'
import { useToast } from '../../composables/useToast'
import AddBookFab from '../library/AddBookFab.vue'
import AppToast from './AppToast.vue'
import BottomSheet from './BottomSheet.vue'
import BottomNav from './BottomNav.vue'

const route = reactive({ path: '/library' })
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }))
const isPlayerVisible = ref(false)
vi.mock('../../composables/usePlayer', () => ({ usePlayer: () => ({ isPlayerVisible, isFullscreen: ref(false) }) }))
vi.mock('../../composables/useAuth', () => ({
  useAuth: () => ({ isLoggedIn: ref(false), serverReachable: ref(true) }),
}))

// happy-dom drops a calc() with var() from a style
vi.mock('../../utils/floating', async (original) => {
  const real = await original<typeof import('../../utils/floating')>()
  const px = (of: (player: boolean) => string) => (player: boolean) => /\d+px/.exec(of(player))![0]
  return { ...real, buttonBottom: px(real.buttonBottom), aboveButton: px(real.aboveButton) }
})

const global = { plugins: [i18n], stubs: { teleport: true, RouterLink: RouterLinkStub } }

beforeEach(() => {
  i18n.global.locale.value = 'ru'
})

describe.each([false, true])('mini player on screen: %s', (visible) => {
  it('messages stand above "+" and the mini player', () => {
    isPlayerVisible.value = visible
    useToast().info('Готово')
    const bottom = (style = '') => Number(/bottom: (\d+)px/.exec(style)?.[1])
    const plus = bottom(mount(AddBookFab, { global }).get('button[aria-label="Добавить книгу"]').attributes('style'))
    const messages = bottom(mount(AppToast, { global }).attributes('style'))
    expect(messages).toBeGreaterThanOrEqual(plus + 52)
  })
})

it('"Sign in" is lit only while it is open', async () => {
  const signIn = mount(BottomNav, { global })
    .findAll('a')
    .find((a) => a.text() === 'Войти')!
  expect(signIn.classes()).not.toContain('text-(--accent)')
  route.path = '/login'
  await nextTick()
  expect(signIn.classes()).toContain('text-(--accent)')
})

it('messages go to the top while a sheet is open: its fields stay free', async () => {
  const toast = mount(AppToast, { global })
  const sheet = mount(BottomSheet, { props: { open: false, label: 'Теги' }, global })
  const atTop = () => toast.classes().some((name) => name.startsWith('top-'))
  expect(atTop()).toBe(false)
  await sheet.setProps({ open: true })
  expect(atTop()).toBe(true)
  sheet.unmount()
  await nextTick()
  expect(atTop()).toBe(false)
})
