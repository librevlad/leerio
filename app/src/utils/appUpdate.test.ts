import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { followUpdates } from './appUpdate'

const screen = { template: '<div />' }
const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})

async function openApp(controller: object | null, isPlaying = () => false) {
  const worker = Object.assign(new EventTarget(), { controller })
  vi.stubGlobal('navigator', { serviceWorker: worker })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: screen },
      { path: '/library', component: screen },
      { path: '/memory', component: screen },
    ],
  })
  followUpdates(router, isPlaying)
  await router.push('/')
  return { router, takeOver: () => worker.dispatchEvent(new Event('controllerchange')) }
}

beforeEach(() => assign.mockClear())

describe('an open page after an update', () => {
  it('moves to the new build with the next screen', async () => {
    const { router, takeOver } = await openApp({})
    takeOver()
    expect(assign).not.toHaveBeenCalled()
    void router.push('/library?q=1')
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/library?q=1'))
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('does not interrupt a book that is playing', async () => {
    let playing = true
    const { router, takeOver } = await openApp({}, () => playing)
    takeOver()
    await router.push('/library')
    expect(assign).not.toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/library')
    playing = false
    void router.push('/memory')
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/memory'))
  })

  it('the first worker of a first visit is not an update, the one after it is', async () => {
    const { router, takeOver } = await openApp(null)
    takeOver()
    await router.push('/library')
    expect(assign).not.toHaveBeenCalled()
    takeOver()
    void router.push('/memory')
    await vi.waitFor(() => expect(assign).toHaveBeenCalled())
  })

  it('a screen whose file is gone opens from the new build', async () => {
    const { router } = await openApp({})
    await router.push('/library')
    window.dispatchEvent(new Event('vite:preloadError'))
    expect(assign).toHaveBeenCalledWith('/library')
  })
})
