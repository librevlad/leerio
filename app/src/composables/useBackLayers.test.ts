import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type { Router } from 'vue-router'

const page = { render: () => null }
const player = ref(false)
const sheet = ref(false)
const keepSheet = ref(false)

let router: Router
let wrapper: VueWrapper

/** The browser answers a history step with an event of its own */
async function settled() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve))
    await flushPromises()
  }
}
async function back() {
  history.back()
  await settled()
}
const at = () => ({ path: location.pathname, shown: router.currentRoute.value.path, overlays: history.state?.overlays })

/** The app as after a page load: the browser's history stays, the script starts anew */
async function start() {
  vi.resetModules()
  const [{ createRouter, createWebHistory, RouterView }, { installBackLayers, useBackLayer }] = await Promise.all([
    import('vue-router'),
    import('./useBackLayers'),
  ])
  router = createRouter({
    history: createWebHistory(),
    routes: ['/', '/library', '/book', '/car'].map((path) => ({ path, component: page })),
  })
  installBackLayers(router)
  const App = defineComponent({
    setup() {
      const close = (overlay: typeof player) => () => (overlay.value = false)
      useBackLayer(() => player.value, close(player))
      useBackLayer(
        () => sheet.value,
        () => (sheet.value = keepSheet.value),
      )
      return () => h(RouterView)
    },
  })
  wrapper = mount(App, { global: { plugins: [router] } })
  await router.isReady()
  await settled()
}

describe('Back closes what is on top before it leaves the page', () => {
  let add: ReturnType<typeof vi.spyOn>
  beforeEach(async () => {
    player.value = sheet.value = false
    add = vi.spyOn(window, 'addEventListener')
    await start()
    await router.push('/library')
    await router.push('/book')
  })
  afterEach(() => {
    wrapper.unmount()
    // This "page" is gone: its listeners must not answer for the next one
    for (const [type, fn, options] of add.mock.calls)
      if (type === 'popstate' || type === 'keydown') window.removeEventListener(type, fn, options)
    add.mockRestore()
  })

  it('the sheet, then the player, then the page', async () => {
    player.value = true
    await settled()
    sheet.value = true
    await settled()

    await back()
    expect([player.value, sheet.value, at().shown]).toEqual([true, false, '/book'])
    await back()
    expect([player.value, sheet.value, at().shown]).toEqual([false, false, '/book'])
    await back()
    expect(at()).toMatchObject({ path: '/library', shown: '/library' })
  })

  it('Esc closes one at a time, and never the page', async () => {
    player.value = true
    await settled()
    sheet.value = true
    await settled()
    const esc = async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await settled()
      return [player.value, sheet.value, at().shown]
    }
    expect(await esc()).toEqual([true, false, '/book'])
    expect(await esc()).toEqual([false, false, '/book'])
    expect(await esc()).toEqual([false, false, '/book'])
  })

  it('a sheet that keeps unsaved text open is still what the next Back is about', async () => {
    keepSheet.value = true
    sheet.value = true
    await settled()
    await back()
    expect([sheet.value, at().shown, at().overlays]).toEqual([true, '/book', 1])
    keepSheet.value = false
    await back()
    expect([sheet.value, at().shown]).toEqual([false, '/book'])
    await back()
    expect(at().shown).toBe('/library')
  })

  it('closed by a button, it leaves no entry behind', async () => {
    player.value = true
    await settled()
    player.value = false
    await settled()
    await back()
    expect(at()).toMatchObject({ path: '/library', shown: '/library' })
  })

  it('opened and closed at once, it does not touch the history', async () => {
    const before = history.length
    player.value = true
    player.value = false
    await settled()
    expect(history.length).toBe(before)
  })

  it('leaving the player for another page: Back returns to the page, not to an empty step', async () => {
    player.value = true
    await settled()
    player.value = false
    await router.push('/car')
    await settled()
    expect(at()).toMatchObject({ path: '/car', shown: '/car' })
    await back()
    expect(at()).toMatchObject({ path: '/book', shown: '/book' })
    await back()
    expect(at()).toMatchObject({ path: '/library', shown: '/library' })
  })

  it('a page opened under the player: the player stays, Back closes it there', async () => {
    player.value = true
    await settled()
    await router.push('/car')
    await settled()
    expect([player.value, at().shown]).toEqual([true, '/car'])
    await back()
    expect([player.value, at().shown]).toEqual([false, '/car'])
    await back()
    expect([player.value, at().shown]).toEqual([false, '/book'])
  })

  it('Forward onto a closed overlay changes nothing', async () => {
    player.value = true
    await settled()
    await back()
    history.forward()
    await settled()
    expect([player.value, at().shown, at().overlays]).toEqual([false, '/book', 0])
    await back()
    expect(at().shown).toBe('/library')
  })

  it('after a reload with overlays open, one Back leaves the page', async () => {
    player.value = true
    await settled()
    sheet.value = true
    await settled()
    wrapper.unmount()
    for (const [type, fn, options] of add.mock.calls)
      if (type === 'popstate') window.removeEventListener(type, fn, options)
    player.value = sheet.value = false
    await start()
    expect(at()).toMatchObject({ shown: '/book' })
    await back()
    expect(at()).toMatchObject({ path: '/library', shown: '/library' })
  })
})
