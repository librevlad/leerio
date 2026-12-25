import { ref } from 'vue'
import { Capacitor } from '@capacitor/core'
import { api } from '../api'

const youtube = ref(false)
let asked: Promise<void> | undefined

/** What this server is able to do; its owner may have left some of it out */
export function useServerFeatures() {
  // Downloading from YouTube is against Google Play policy: the app never offers it
  if (!Capacitor.isNativePlatform()) {
    asked ??= api.getConstants().then(
      (server) => void (youtube.value = server.youtube),
      () => (asked = undefined),
    )
  }
  return { youtube }
}
