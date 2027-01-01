import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { useRecords } from '../composables/useRecords'
import i18n from '../i18n'
import { clearAll, storage } from '../test/idbMemory'
import type { Book } from '../types'
import CollectionsView from './CollectionsView.vue'
import CollectionView from './CollectionView.vue'

vi.mock('idb-keyval', () => import('../test/idbMemory'))
vi.mock('../composables/useAuth', () => ({ useAuth: () => ({ isLoggedIn: ref(false) }) }))
vi.mock('../api', () => ({ api: {}, coverUrl: () => '' }))
const known = new Map([
  ['7', { id: '7', title: 'Кобзар', author: 'Шевченко' }],
  ['lb:1', { id: 'lb:1', title: 'Вий', author: 'Гоголь' }],
] as [string, Book][])
vi.mock('../composables/useKnownBooks', () => ({
  useKnownBooks: () => ({ books: ref(known), loadSeen: async () => {}, loadCatalog: async () => {} }),
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../composables/useToast', () => ({ useToast: () => toast }))
const route = vi.hoisted(() => ({ name: 'collection', params: { id: '' } }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('vue-router', async (original) => ({
  ...(await original<object>()),
  useRoute: () => route,
  useRouter: () => router,
}))

const records = useRecords()
let w: VueWrapper
async function open(view: typeof CollectionView | typeof CollectionsView) {
  w?.unmount()
  w = mount(view, { global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub, teleport: true } } })
  await flushPromises()
}
const button = (label: string) =>
  w.findAll('button').find((b) => b.text() === label || b.attributes('aria-label') === label)!
async function press(target: { trigger: (e: string) => Promise<void> }, event = 'click') {
  await target.trigger(event)
  await flushPromises()
}

beforeEach(() => {
  clearAll()
  vi.clearAllMocks()
  i18n.global.locale.value = 'ru'
})

describe('collections', () => {
  it('a new one opens at once and is in the list', async () => {
    await open(CollectionsView)
    expect(w.text()).toContain('Нет коллекций')
    await w.get('input').setValue('Дорога')
    await press(w.get('form'), 'submit')
    const [col] = await records.getCollections()
    expect(router.push).toHaveBeenCalledWith({ name: 'collection', params: { id: col!.id } })
    expect(w.findAll('[data-testid="collection"]').map((c) => c.text())).toEqual(['Дорога0 книг'])
  })

  it('books are picked and taken out, the name is changed', async () => {
    const col = await records.addCollection('Дорога')
    route.params.id = String(col.id)
    await open(CollectionView)
    await press(button('Книги'))
    for (const box of w.findAll('[role="checkbox"]')) await press(box)
    await press(button('Готово'))
    const titles = () => w.findAll('[data-testid="collection-book"]').map((b) => b.find('p').text())
    expect(titles()).toEqual(['Вий', 'Кобзар'])

    await press(button('Убрать из коллекции'))
    expect(titles()).toEqual(['Кобзар'])
    toast.success.mock.lastCall![1].run()
    await flushPromises()
    expect(titles()).toEqual(['Вий', 'Кобзар'])

    await press(button('Изменить'))
    await w.get('form input').setValue('Далека дорога')
    await press(w.get('form'), 'submit')
    expect(w.get('h1').text()).toBe('Далека дорога')
  })

  it('books are put in another order', async () => {
    const col = await records.addCollection('Дорога', ['7', 'lb:1'])
    route.params.id = String(col.id)
    await open(CollectionView)
    await press(button('Порядок книг'))
    await press(button('Поднять «Вий»'))
    expect(await records.getCollections()).toMatchObject([{ books: ['lb:1', '7'] }])
    expect(w.findAll('[data-testid="collection-book"]').map((b) => b.find('p').text())).toEqual(['Вий', 'Кобзар'])
  })

  it.each(['book', 'collection'])('a failed removal of a %s does not offer false undo', async (kind) => {
    const col = await records.addCollection('Дорога', ['7'])
    route.params.id = String(col.id)
    await open(CollectionView)
    if (kind === 'collection') await press(button('Изменить'))
    storage.beforeWrite = () => {
      throw new Error('storage unavailable')
    }
    try {
      await press(button(kind === 'book' ? 'Убрать из коллекции' : 'Удалить'))
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(toast.success).not.toHaveBeenCalled()
      expect(await records.getCollections()).toMatchObject([{ name: 'Дорога', books: ['7'] }])
    } finally {
      delete storage.beforeWrite
    }
  })

  it('a deleted one leads back to the list and can be brought back', async () => {
    const col = await records.addCollection('Дорога', ['7'])
    route.params.id = String(col.id)
    await open(CollectionView)
    await press(button('Изменить'))
    await press(button('Удалить'))
    expect(await records.getCollections()).toEqual([])
    expect(router.replace).toHaveBeenCalledWith({ name: 'collections' })
    toast.success.mock.lastCall![1].run()
    await flushPromises()
    expect(await records.getCollections()).toMatchObject([{ name: 'Дорога', books: ['7'] }])
  })
})
