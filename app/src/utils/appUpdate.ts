import type { Router } from 'vue-router'

/**
 * The service worker of a new build takes over at once and drops the files of the old one. A page that is open
 * moves to the new build with the next screen, unless a book is playing.
 */
export function followUpdates(router: Router, isPlaying: () => boolean) {
  const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined
  let controlled = !!worker?.controller
  let outdated = false
  let target = ''

  worker?.addEventListener('controllerchange', () => {
    outdated = controlled // the very first worker brings nothing new
    controlled = true
  })
  if (import.meta.env.PROD) {
    const registered = worker?.register('/sw.js')
    registered?.catch(() => {}) // the app works without it
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registered?.then((r) => r.update()).catch(() => {})
    })
  }

  function open(path: string) {
    const { pathname, search, hash } = window.location
    // "Back" has changed the address by now
    if (path === pathname + search + hash) window.location.reload()
    else window.location.assign(path)
  }

  router.beforeEach((to) => {
    target = to.fullPath
    if (!outdated || isPlaying()) return true
    open(target)
    return new Promise<boolean>(() => {}) // this page is about to go
  })

  // A screen of the old build that was not opened before is gone. At the start there is no newer page to open.
  window.addEventListener('vite:preloadError', () => {
    if (router.currentRoute.value.matched.length) open(target)
  })
}
