<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted, computed, onErrorCaptured } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import AppSidebar from './components/layout/AppSidebar.vue'
import BottomNav from './components/layout/BottomNav.vue'
import AppToast from './components/layout/AppToast.vue'
import MiniPlayer from './components/player/MiniPlayer.vue'
import FullscreenPlayer from './components/player/FullscreenPlayer.vue'
import { onChapterMissing, usePlayer } from './composables/usePlayer'
import { useFolderChanges } from './composables/useFolderChanges'
import { useDownloads } from './composables/useDownloads'
import { useAuth } from './composables/useAuth'
import { useNetwork } from './composables/useNetwork'
import { useCategories } from './composables/useCategories'
import { useSync } from './composables/useSync'
import { useFileScanner } from './composables/useFileScanner'
import { useLocalBooks } from './composables/useLocalBooks'
import { isServerBook } from './composables/useLocalData'
import { openBook, rememberBook } from './composables/useServerNumbers'
import { useToast } from './composables/useToast'
import { useTracking } from './composables/useTelemetry'
import { usePro } from './composables/usePro'
import { IconX } from './components/shared/icons'
import { STORAGE } from './constants/storage'
import { ApiError } from './utils/apiError'
import { deviceBook } from './utils/deviceBook'
import { errorText } from './utils/errorText'
import { pageEntered } from './utils/pageScroll'
import { breaksScreen, isActionError } from './utils/screenError'
import { nativeEnabled } from './utils/nativePlayback'
import type { Book } from './types'

const { t } = useI18n()
const sidebarCollapsed = ref(false)
const apkBannerDismissed = ref(localStorage.getItem(STORAGE.APK_DISMISSED) === '1')
const player = usePlayer()
const { isPlayerVisible } = player
const downloads = useDownloads()
const pro = usePro()
const { loading: authLoading, protocolMismatch } = useAuth()
const { isOnline } = useNetwork()
const { load: loadCategories } = useCategories()
useSync()
const route = useRoute()
const router = useRouter()

const STORE_PAGE = 'https://play.google.com/apps/testing/com.leerio.app'

/** The app gets its new version from the store, the site with the page */
function update() {
  if (downloads.isNative.value) window.open(STORE_PAGE, '_system')
  else window.location.reload()
}

const isMobileWeb = computed(() => !downloads.isNative.value && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent))
const showApkBanner = computed(() => isMobileWeb.value && !apkBannerDismissed.value)
function dismissApkBanner() {
  apkBannerDismissed.value = true
  localStorage.setItem(STORAGE.APK_DISMISSED, '1')
}

const isLoginPage = computed(() => route.name === 'login')
const isWelcomePage = computed(() => route.name === 'welcome')
const isLandingPage = computed(() => route.name === 'landing')
const isCarMode = computed(() => route.name === 'car')
const isStandalonePage = computed(
  () => isLoginPage.value || isWelcomePage.value || isLandingPage.value || isCarMode.value,
)
// APK: device books need no server — never hold the whole UI on the auth check (offline-first)
const holdForAuth = computed(() => authLoading.value && !downloads.isNative.value)

function onKeydown(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) return
  if (!player.currentBook.value) return

  switch (e.code) {
    case 'Space':
      e.preventDefault()
      player.togglePlay()
      break
    case 'ArrowRight':
      if (e.shiftKey) {
        player.nextTrack()
      } else {
        player.skipForward()
      }
      break
    case 'ArrowLeft':
      if (e.shiftKey) {
        player.prevTrack()
      } else {
        player.skipBackward()
      }
      break
  }
}

const appError = ref(false)
const toast = useToast()

onErrorCaptured((err, _instance, info) => {
  console.error('[App] Uncaught component error:', err)
  if (breaksScreen(info)) appError.value = true
  else if (isActionError(info)) toast.error(errorText(err))
  return false
})

const { validateFsBooks, getFsBook, checkFsBook, fsBooks } = useFileScanner()
let nativePublishTimer: ReturnType<typeof setTimeout> | undefined
watch(
  fsBooks,
  () => {
    if (!nativeEnabled()) return
    if (nativePublishTimer) clearTimeout(nativePublishTimer)
    nativePublishTimer = setTimeout(() => void player.syncNativeLibrary().catch(() => {}), 1000)
  },
  { deep: true },
)
const { getLocalBook } = useLocalBooks()
onChapterMissing(useFolderChanges().takeNewFiles)

function resumeBook(book: Book) {
  if (player.currentBook.value) return // user already started something
  if (route.name === 'login' || route.name === 'landing') return // don't auto-resume on login/landing
  const opening = player.loadBook(book, undefined, false) // resume position but don't autoplay
  player.closeFullscreen() // show MiniPlayer, not fullscreen
  return opening
}

// Memory names the books that were listened to, also when they are not in the public catalog
watch(player.currentBook, (book) => {
  if (book && isServerBook(book.id)) rememberBook(book).catch(() => {})
})

function forgetLastPlayed() {
  try {
    localStorage.removeItem(STORAGE.LAST_PLAYED)
  } catch {
    /* ignore */
  }
}

// Auto-resume last played book (instant resume — 0 clicks)
let autoResumed = false
const resumeSettled = ref(false)
async function autoResume() {
  if (autoResumed) return
  autoResumed = true
  if (!player.currentBook.value) await resumeLastPlayed()
  resumeSettled.value = true
}

async function resumeLastPlayed() {
  if (nativeEnabled() && (await player.restoreNative())) return
  if (player.currentBook.value) return
  try {
    const raw = localStorage.getItem(STORAGE.LAST_PLAYED)
    if (!raw) return
    const { id } = JSON.parse(raw) as { id: string }
    if (!id) return
    // Device-folder / IndexedDB books resume without the network (offline-first)
    if (id.startsWith('fs:') || id.startsWith('lb:')) {
      const local = id.startsWith('fs:') ? getFsBook(id) : getLocalBook(id)
      if (!local) return
      const book = deviceBook(local)
      // The folder may have been deleted in a file manager: no dead "Retry" for a book that is gone
      if (id.startsWith('fs:') && !(await checkFsBook(id))) return forgetLastPlayed()
      return await resumeBook(book)
    }
    await resumeBook(await openBook(id))
  } catch (e) {
    // Only a deleted book clears "last played" — being offline must not lose Continue Listening
    if (e instanceof ApiError && e.status === 404) forgetLastPlayed()
  }
}

// Car mode opened by its address stays for the book that is being resumed; with none it has nothing to show
watch(
  () => isCarMode.value && resumeSettled.value && !player.currentBook.value,
  (empty) => {
    if (empty) void router.replace('/my-library')
  },
)

// Device-folder book: resume right away — no network involved. Others wait for the auth check.
const lastPlayedIsDeviceBook = (() => {
  try {
    return ((JSON.parse(localStorage.getItem(STORAGE.LAST_PLAYED) || '{}') as { id?: string }).id ?? '').startsWith(
      'fs:',
    )
  } catch {
    return false
  }
})()
if (lastPlayedIsDeviceBook) onMounted(autoResume)
watch(
  () => authLoading.value,
  (loading) => {
    if (!loading) autoResume()
  },
  { immediate: true },
)

onMounted(() => {
  downloads.init()
  loadCategories()
  window.addEventListener('keydown', onKeydown)
  validateFsBooks() // Non-blocking — fire and forget
  // A book narrated while the app was closed joins the library now
  if (downloads.isNative.value) void import('./composables/useNarration').then((m) => m.useNarration().sync())
  // Leerio Pro: ask Play now and on every return to the app (a payment may have gone through, a plan ended)
  if (downloads.isNative.value) {
    void pro.refresh()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void pro.refresh()
    })
  }

  // Track session start with UTM source for signup attribution
  const params = new URLSearchParams(window.location.search)
  const utmSource = params.get('utm_source') || params.get('ref') || ''
  const utmMedium = params.get('utm_medium') || ''
  const utmCampaign = params.get('utm_campaign') || ''
  if (utmSource) {
    sessionStorage.setItem('signup_source', utmSource)
  }
  const { track } = useTracking()
  track('session_active', {
    source: utmSource || sessionStorage.getItem('signup_source') || 'direct',
    medium: utmMedium,
    campaign: utmCampaign,
    referrer: document.referrer || '',
  })
})

onUnmounted(() => {
  if (nativePublishTimer) clearTimeout(nativePublishTimer)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <!-- Error boundary fallback -->
  <div
    v-if="appError"
    class="flex min-h-dvh min-h-screen flex-col items-center justify-center gap-4"
    style="background: var(--bg)"
  >
    <p class="text-[16px] font-semibold text-(--t1)">{{ t('common.errorOccurred') }}</p>
    <button class="btn btn-primary min-h-11" @click="appError = false">
      {{ t('common.retry') }}
    </button>
  </div>

  <!-- Standalone pages: Login / Welcome / Landing / Car Mode (no sidebar/nav) -->
  <router-view v-else-if="isStandalonePage" />

  <!-- Waiting for the auth check -->
  <div
    v-else-if="holdForAuth"
    class="mobile-top-pad mx-auto px-4 py-5 md:px-8 md:py-8"
    style="max-width: 1400px"
    role="status"
    :aria-label="t('common.loading')"
    data-testid="app-skeleton"
  >
    <div class="skeleton mb-6 h-7 w-40" />
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <div v-for="i in 8" :key="i" class="skeleton h-72" />
    </div>
  </div>

  <!-- App layout -->
  <div v-else class="flex min-h-dvh min-h-screen">
    <AppSidebar v-model:collapsed="sidebarCollapsed" class="hidden md:flex" />
    <main
      class="flex-1 overflow-y-auto scroll-smooth transition-all duration-300"
      :class="[sidebarCollapsed ? 'md:ml-16' : 'md:ml-60']"
    >
      <!-- Offline banner (web: the library comes from the server). The app plays books from the phone
           and narrates offline -->
      <transition name="offline-bar">
        <div
          v-if="!isOnline && !downloads.isNative.value"
          class="fixed top-0 right-0 left-0 z-50 flex items-center justify-center gap-2 py-1.5 text-[11px] font-medium"
          :class="[sidebarCollapsed ? 'md:left-16' : 'md:left-60']"
          style="background: rgba(220, 38, 38, 0.9); color: white; backdrop-filter: blur(8px)"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <line x1="1" y1="1" x2="23" y2="23" />
            <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55" />
            <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39" />
            <path d="M10.71 5.05A16 16 0 0 1 22.56 9" />
            <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88" />
            <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
            <line x1="12" y1="20" x2="12.01" y2="20" />
          </svg>
          {{ t('common.offlineMsg') }}
        </div>
      </transition>

      <!-- The page starts below the offline bar -->
      <div v-if="!isOnline && !downloads.isNative.value" class="h-7" />

      <div
        v-if="protocolMismatch"
        role="status"
        class="mx-4 my-2 flex items-center gap-3 rounded-lg py-1 pr-1 pl-3 text-sm text-(--t1)"
        style="background: var(--accent-bg)"
        data-testid="protocol-transition"
      >
        <span class="min-w-0 flex-1">{{ t('errors.tooOld') }}</span>
        <button
          class="min-h-11 shrink-0 rounded-lg border-0 bg-transparent px-3 text-[12px] font-bold text-(--accent)"
          @click="update"
        >
          {{ t('errors.update') }}
        </button>
      </div>

      <!-- APK install banner (mobile web only) -->
      <div
        v-if="showApkBanner"
        class="flex items-center gap-3 px-4 py-2.5"
        style="background: var(--accent-bg); border-bottom: 1px solid rgba(255, 138, 0, 0.15)"
      >
        <img src="/logo.png" alt="" class="h-8 w-8 rounded-lg" />
        <div class="min-w-0 flex-1">
          <p class="text-[12px] font-semibold text-(--t1)">{{ t('book.installApp') }}</p>
        </div>
        <a
          :href="STORE_PAGE"
          class="shrink-0 rounded-lg border-0 px-3 py-1.5 text-[12px] font-bold text-white no-underline"
          style="background: var(--gradient-accent)"
        >
          Google Play
        </a>
        <button
          class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-(--t3) hover:text-(--t1)"
          @click="dismissApkBanner"
        >
          <IconX :size="14" />
        </button>
      </div>

      <div
        class="mobile-top-pad mx-auto px-4 py-5 md:px-8 md:py-8 md:pb-8"
        style="max-width: 1400px"
        :class="isPlayerVisible ? 'mobile-bottom-pad-player' : 'mobile-bottom-pad'"
      >
        <router-view v-slot="{ Component }">
          <transition name="page" mode="out-in" @enter="pageEntered">
            <component :is="Component" />
          </transition>
        </router-view>
      </div>
    </main>
    <MiniPlayer :class="[sidebarCollapsed ? 'md:left-16' : 'md:left-60']" />
    <Teleport to="body">
      <FullscreenPlayer />
    </Teleport>
    <BottomNav />
    <AppToast />
  </div>
</template>
