import { createApp } from 'vue'
import { Capacitor } from '@capacitor/core'
import App from './App.vue'
import router from './router'
import i18n from './i18n'
import ripple from './directives/ripple'
import { usePlayer } from './composables/usePlayer'
import { followUpdates } from './utils/appUpdate'
import './style.css'

if (Capacitor.isNativePlatform()) {
  // The APK ships its own assets. A service worker would keep serving the previous
  // version's precached bundle after every app update — remove any left from older builds.
  navigator.serviceWorker
    ?.getRegistrations()
    .then((regs) => regs.forEach((r) => r.unregister()))
    .catch(() => {})
} else {
  followUpdates(router, () => usePlayer().isPlaying.value)
  void caches?.delete('api-cache') // earlier versions kept answers about a person in it
}

const app = createApp(App)
app.use(router)
app.use(i18n)
app.directive('ripple', ripple)
app.mount('#app')
