import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import i18n from '../../i18n'
import { useToast } from '../../composables/useToast'
import AddBookFab from '../library/AddBookFab.vue'
import EditBookDialog from '../book/EditBookDialog.vue'
import PaywallModal from '../shared/PaywallModal.vue'
import AppToast from './AppToast.vue'
import BottomSheet from './BottomSheet.vue'
import BottomNav from './BottomNav.vue'

const route = reactive({ path: '/library' })
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }))
const isPlayerVisible = ref(false)
vi.mock('../../composables/usePlayer', () => ({
  usePlayer: () => ({ isPlayerVisible, isFullscreen: ref(false) }),
  readChapters: async () => [],
}))
vi.mock('../../composables/useAuth', () => ({
  useAuth: () => ({ isLoggedIn: ref(false), serverReachable: ref(true) }),
}))

vi.mock('../../api', () => ({
  apiUrl: (path: string) => path,
  api: { getConstants: async () => ({ youtube: false }), getPaymentPlan: async () => null },
}))

// happy-dom drops a calc() with var() from a style
vi.mock('../../utils/floating', async (original) => {
  const real = await original<typeof import('../../utils/floating')>()
  const px = (of: (player: boolean) => string) => (player: boolean) => /\d+px/.exec(of(player))![0]
  return { ...real, buttonBottom: px(real.buttonBottom), aboveButton: px(real.aboveButton) }
})

const global = { plugins: [i18n], stubs: { teleport: true, RouterLink: RouterLinkStub }, directives: { ripple: {} } }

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

it.each([
  ['a sheet', BottomSheet, { label: 'Теги' }],
  [
    'the edit dialog of a book',
    EditBookDialog,
    { bookId: 'ub:me:a', title: 'Книга', author: '', cover: '', busy: false },
  ],
  ['the limit of the free plan', PaywallModal, {}],
])('messages go to the top while %s is open: its fields and buttons stay free', async (_name, sheet, props) => {
  const toast = mount(AppToast, { global })
  const w = mount(sheet as typeof BottomSheet, {
    props: { open: false, ...props } as { open: boolean; label: string },
    global,
  })
  const atTop = () => toast.classes().some((name) => name.startsWith('top-'))
  expect(atTop()).toBe(false)
  await w.setProps({ open: true })
  expect(atTop()).toBe(true)
  w.unmount()
  await nextTick()
  expect(atTop()).toBe(false)
})
