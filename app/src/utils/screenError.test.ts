import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { type Component, defineComponent, ErrorCodes, h, nextTick, onErrorCaptured, ref } from 'vue'
import { breaksScreen, isActionError } from './screenError'

/** What Vue reports to a parent about an error of this child */
async function report(child: Component, act?: (w: ReturnType<typeof mount>) => unknown) {
  const seen: string[] = []
  const w = mount(
    defineComponent({
      setup() {
        onErrorCaptured((_err, _instance, info) => {
          seen.push(info)
          return false
        })
        return () => h('div', [h(child)])
      },
    }),
  )
  await act?.(w)
  await nextTick()
  return seen
}

describe('what an error does to the screen', () => {
  it('a failed click, also an async one, leaves the screen', async () => {
    const fail = vi.fn(() => {
      throw new Error('no')
    })
    const click = (w: ReturnType<typeof mount>) => w.find('button').trigger('click')
    const sync = await report({ render: () => h('button', { onClick: fail }) }, click)
    const late = await report({ render: () => h('button', { onClick: async () => fail() }) }, click)
    for (const info of [...sync, ...late]) {
      expect(breaksScreen(info)).toBe(false)
      expect(isActionError(info)).toBe(true)
    }
    expect([sync.length, late.length]).toEqual([1, 1])
  })

  it('an error of setup or of drawing replaces it', async () => {
    const setup = await report({
      setup() {
        throw new Error('no')
      },
      render: () => null,
    })
    const broken = ref(false)
    const redraw = await report(
      {
        render() {
          if (broken.value) throw new Error('no')
          return h('p')
        },
      },
      () => (broken.value = true),
    )
    expect(setup.length).toBeGreaterThan(0)
    expect(redraw).toHaveLength(1)
    expect([...setup, ...redraw].some((info) => !breaksScreen(info))).toBe(false)
  })

  it('a hook that failed in the background is neither', async () => {
    const [info] = await report({
      mounted() {
        throw new Error('no')
      },
      render: () => h('p'),
    })
    expect(breaksScreen(info!)).toBe(false)
    expect(isActionError(info!)).toBe(false)
  })

  it('knows the numbered links of the production build', () => {
    const link = (code: ErrorCodes) => `https://vuejs.org/error-reference/#runtime-${code}`
    expect(breaksScreen(link(ErrorCodes.RENDER_FUNCTION))).toBe(true)
    expect(breaksScreen(link(ErrorCodes.NATIVE_EVENT_HANDLER))).toBe(false)
    expect(breaksScreen(link(ErrorCodes.APP_WARN_HANDLER))).toBe(false)
    expect(isActionError(link(ErrorCodes.NATIVE_EVENT_HANDLER))).toBe(true)
  })
})
