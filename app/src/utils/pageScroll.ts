/**
 * Where a page is scrolled to when it opens. "Back" returns to the place it was left at, which exists only once the
 * page has replaced the previous one and its list, often still loading, is tall enough.
 */
const ENTER_MS = 600
const LIST_MS = 5_000

let entered = () => {}

/** Call when the new page has taken the place of the old one */
export const pageEntered = () => entered()

export const nextPage = () =>
  new Promise<void>((resolve) => {
    entered = resolve
    setTimeout(resolve, ENTER_MS) // between pages of a different layout nothing says so
  })

/** False: the list did not grow that long, or the listener has scrolled by themselves meanwhile */
export function untilReachable(top: number): Promise<boolean> {
  return new Promise((resolve) => {
    const gestures = ['touchstart', 'wheel', 'keydown'] as const
    const end = (reachable: boolean) => {
      clearInterval(poll)
      gestures.forEach((name) => window.removeEventListener(name, taken))
      resolve(reachable)
    }
    const taken = () => end(false)
    const until = Date.now() + LIST_MS
    const check = () => {
      if (document.documentElement.scrollHeight - window.innerHeight >= top) end(true)
      else if (Date.now() > until) end(false)
    }
    const poll = setInterval(check, 50)
    gestures.forEach((name) => window.addEventListener(name, taken, { passive: true }))
    check()
  })
}
