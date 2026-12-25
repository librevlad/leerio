/**
 * Overlays the system or browser "Back" closes before it leaves the page, the topmost first; Esc closes them too.
 *
 * Every open overlay stands on its own history entry with the page's URL, marked with how many overlays
 * are open there. "Back" steps down one entry and the overlay above it closes. An overlay closed by a
 * button takes its entry away. A navigation first takes the entries away, so none is left between pages.
 */
import { nextTick, onScopeDispose, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, START_LOCATION, type Router } from 'vue-router'

interface Layer {
  isOpen: () => boolean
  close: () => void
}

const overlaysAt = (state: { overlays?: number } | null) => state?.overlays ?? 0

const open: Layer[] = []
/** Our entries above the page's own, left over from before a reload included */
let entries = overlaysAt(history.state)
/** vue-router's number of the page's entry: overlay entries repeat it */
let page: number | undefined = history.state?.position
/** Our own step back is under way: the browser answers with a popstate */
let stepping = false
/** A navigation is under way: overlays keep no entries until it ends */
let navigating = false
const waiting: (() => void)[] = []

function settle() {
  if (stepping) return
  const wanted = navigating ? 0 : open.length
  if (entries > wanted) {
    stepping = true
    history.go(wanted - entries)
    return
  }
  if (entries === 0 && wanted > 0) history.replaceState({ ...history.state, overlays: 0 }, '')
  while (entries < wanted) history.pushState({ ...history.state, overlays: ++entries }, '')
  for (const done of waiting.splice(0)) done()
}

function onPopState(e: PopStateEvent) {
  const samePage = e.state?.position === page
  const own = stepping
  const before = entries
  stepping = false
  page = e.state?.position
  entries = overlaysAt(e.state)
  if (samePage) e.stopImmediatePropagation() // the page did not change: nothing for the router to do

  const closed = own ? [] : open.splice(samePage ? entries : 0)
  closed.reverse().forEach((layer) => layer.close())
  if (closed.length) void nextTick(() => keepUnclosed(closed.reverse()))
  if (samePage && !own && !closed.length && entries < before) {
    history.go(-entries - 1) // an entry from before a reload: its overlay is long gone, "Back" means the page
    return
  }
  settle()
}

/** The listener may have answered "no" to a question about unsaved text */
function keepUnclosed(layers: Layer[]) {
  const kept = layers.filter((layer) => layer.isOpen() && !open.includes(layer))
  if (!kept.length) return
  open.push(...kept)
  settle()
}

// Registered on import, ahead of the router's own listener
window.addEventListener('popstate', onPopState, { capture: true })

// On the window, after the page: a field that uses Esc itself stops the event
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') open[open.length - 1]?.close()
})

function drop(layer: Layer) {
  const i = open.indexOf(layer)
  if (i < 0) return
  open.splice(i, 1)
  settle()
}

/** Call in setup: while `isOpen` holds, "Back" and Esc call `close`. A `close` that leaves it open is asked again next time. */
export function useBackLayer(isOpen: () => boolean, close: () => void) {
  let disposed = false
  const layer = { isOpen: () => !disposed && isOpen(), close }
  watch(
    isOpen,
    (now) => {
      if (!now) return drop(layer)
      open.push(layer)
      settle()
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    disposed = true
    drop(layer)
  })
}

export function installBackLayers(router: Router) {
  router.beforeEach((_to, from) => {
    if (from === START_LOCATION) return
    navigating = true
    settle()
    if (stepping) return new Promise<void>((resolve) => waiting.push(resolve))
  })
  const arrived = () => {
    navigating = false
    page = history.state?.position
    settle()
  }
  router.afterEach((_to, from, failure) => {
    if (from === START_LOCATION) {
      page = history.state?.position
      return
    }
    // A cancelled navigation gave way to a newer one, which ends here too
    if (!isNavigationFailure(failure, NavigationFailureType.cancelled)) arrived()
  })
  router.onError(arrived)
}
