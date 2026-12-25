import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import router from '../router'
import { pageEntered, untilReachable } from './pageScroll'

const tall = (height: number) =>
  Object.defineProperty(document.documentElement, 'scrollHeight', { value: height, configurable: true })

beforeEach(() => {
  vi.useFakeTimers()
  tall(500)
  vi.stubGlobal('innerHeight', 500)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the place a page was left at', () => {
  it('is waited for while the list is loading', async () => {
    const reachable = vi.fn()
    void untilReachable(900).then(reachable)
    await vi.advanceTimersByTimeAsync(1000)
    expect(reachable).not.toHaveBeenCalled()
    tall(2000)
    await vi.advanceTimersByTimeAsync(100)
    expect(reachable).toHaveBeenCalledWith(true)
  })

  it('is given up when the listener scrolls meanwhile, or the list stays short', async () => {
    const touched = untilReachable(900)
    window.dispatchEvent(new Event('touchstart'))
    expect(await touched).toBe(false)
    const short = untilReachable(900)
    await vi.advanceTimersByTimeAsync(6000)
    expect(await short).toBe(false)
  })
})

describe('scrolling between pages', () => {
  const scroll = (to: string, from: string, saved: { left: number; top: number } | null) => {
    const target = router.resolve(to) as never
    router.currentRoute.value = target
    const result = router.options.scrollBehavior!(target, router.resolve(from) as never, saved)
    pageEntered()
    return result
  }

  it('Back returns to the saved place, a new page opens at its top', async () => {
    tall(5000)
    expect(await scroll('/library', '/book/7', { left: 0, top: 900 })).toEqual({ left: 0, top: 900 })
    expect(await scroll('/book/7', '/library', null)).toEqual({ left: 0, top: 0 })
  })

  it('a changed filter leaves the page where it is', async () => {
    expect(await scroll('/library?q=a', '/library', null)).toBe(false)
  })
})
