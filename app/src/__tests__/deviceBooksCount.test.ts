import { expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import i18n from '../i18n'
import SettingsView from '../views/SettingsView.vue'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }), useRoute: () => ({ query: {} }) }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  api: new Proxy({}, { get: () => vi.fn(async () => Promise.reject(new Error('offline'))) }),
}))

it('Settings count the books of the device: added from files and found in folders', async () => {
  i18n.global.locale.value = 'ru'
  const book = { title: 'T', author: '', tracks: [], addedAt: '' }
  localStorage.setItem('leerio_local_books', JSON.stringify([{ ...book, id: 'lb:1' }]))
  localStorage.setItem(
    'leerio_fs_books',
    JSON.stringify({ 'fs:a': { ...book, id: 'fs:a' }, 'fs:b': { ...book, id: 'fs:b' } }),
  )
  const w = mount(SettingsView, {
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, teleport: true }, directives: { ripple: {} } },
  })
  await flushPromises()
  const row = w.findAll('.settings-row').find((r) => r.text().includes(i18n.global.t('settings.storageLocal')))!
  expect(row.text()).toMatch(/3$/)
})
