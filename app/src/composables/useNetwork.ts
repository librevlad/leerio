import { ref, onUnmounted } from 'vue'
import { Capacitor } from '@capacitor/core'
import { useToast } from './useToast'

const isOnline = ref(navigator.onLine)
const reconnectCallbacks: Array<() => void> = []
let initialized = false

function init() {
  if (initialized) return
  initialized = true

  const toast = useToast()

  window.addEventListener('online', () => {
    isOnline.value = true
    import('../i18n')
      .then((m) => toast.success(m.default.global.t('common.online')))
      .catch(() => toast.success('Online'))
    reconnectCallbacks.forEach((cb) => cb())
  })

  window.addEventListener('offline', () => {
    isOnline.value = false
  })
}

/** Register a permanent reconnect callback (never removed, for singleton composables). */
export function onReconnectPermanent(callback: () => void) {
  reconnectCallbacks.push(callback)
}

export function useNetwork() {
  init()

  /** Register a reconnect callback that is removed when the calling component unmounts. */
  function onReconnect(callback: () => void) {
    reconnectCallbacks.push(callback)
    onUnmounted(() => {
      const idx = reconnectCallbacks.indexOf(callback)
      if (idx !== -1) reconnectCallbacks.splice(idx, 1)
    })
  }

  /** On the web a bar over every page says that there is no connection: nothing else has to */
  const saidByBar = () => !isOnline.value && !Capacitor.isNativePlatform()

  return { isOnline, onReconnect, saidByBar }
}
