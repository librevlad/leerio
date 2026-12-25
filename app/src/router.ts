import { createRouter, createWebHistory } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { useAuth } from './composables/useAuth'
import { installBackLayers } from './composables/useBackLayers'
import { STORAGE } from './constants/storage'
import { nextPage, untilReachable } from './utils/pageScroll'

const router = createRouter({
  history: createWebHistory(),
  async scrollBehavior(to, from, saved) {
    if (to.path === from.path) return saved ?? false
    await nextPage()
    if (router.currentRoute.value !== to) return false
    if (!saved) return { left: 0, top: 0 }
    return (await untilReachable(saved.top)) && router.currentRoute.value === to && saved
  },
  routes: [
    {
      path: '/welcome',
      name: 'welcome',
      component: () => import('./views/WelcomeView.vue'),
      meta: { public: true, title: 'Welcome' },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true, title: 'Login' },
    },
    {
      path: '/',
      name: 'landing',
      component: () => import('./views/LandingView.vue'),
      meta: { public: true, title: 'Leerio — Audiobook Cloud Player' },
    },
    {
      path: '/library',
      name: 'library',
      component: () => import('./views/LibraryView.vue'),
      meta: { title: 'Catalog', public: true },
    },
    {
      path: '/book/:id',
      name: 'book',
      component: () => import('./views/BookDetailView.vue'),
      meta: { public: true },
    },
    {
      path: '/memory',
      name: 'memory',
      component: () => import('./views/MemoryView.vue'),
      meta: { title: 'Memory', public: true },
    },
    {
      path: '/collections',
      name: 'collections',
      component: () => import('./views/CollectionsView.vue'),
      meta: { title: 'Collections', public: true },
    },
    {
      path: '/collections/:id',
      name: 'collection',
      component: () => import('./views/CollectionView.vue'),
      meta: { title: 'Collections', public: true },
    },
    {
      path: '/history',
      name: 'history',
      component: () => import('./views/HistoryView.vue'),
      meta: { title: 'History' },
    },
    {
      path: '/my-library',
      name: 'my-library',
      component: () => import('./views/MyLibraryView.vue'),
      meta: { title: 'My Library' },
    },
    {
      path: '/my-books',
      redirect: '/my-library',
    },
    {
      path: '/upload',
      name: 'upload',
      component: () => import('./views/UploadView.vue'),
      meta: { title: 'Upload', public: true },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./views/SettingsView.vue'),
      meta: { title: 'Settings', public: true },
    },
    {
      path: '/scan-results',
      name: 'scan-results',
      component: () => import('./views/ScanResultsView.vue'),
      meta: { title: 'Scan Results', public: true },
    },
    {
      path: '/cloud',
      name: 'cloud',
      component: () => import('./views/CloudView.vue'),
      meta: { title: 'Cloud', public: true },
    },
    {
      path: '/narrate',
      name: 'narrate',
      component: () => import('./views/NarrateView.vue'),
      meta: { title: 'Narrate', public: true },
    },
    {
      path: '/youtube-import',
      name: 'youtube-import',
      component: () => import('./views/YouTubeImportView.vue'),
      meta: { title: 'YouTube Import' },
    },
    {
      path: '/car',
      name: 'car',
      component: () => import('./views/CarModeView.vue'),
      meta: { public: true, title: 'Car Mode' },
    },
    {
      path: '/legal/dmca',
      name: 'dmca',
      component: () => import('./views/DmcaView.vue'),
      meta: { public: true, title: 'DMCA Policy' },
    },
    {
      path: '/:pathMatch(.*)*',
      component: () => import('./views/NotFoundView.vue'),
      meta: { public: true },
    },
  ],
})

installBackLayers(router)

router.beforeEach(async (to) => {
  const { checkAuth, isLoggedIn } = useAuth()

  if (to.name === 'youtube-import' && Capacitor.isNativePlatform()) return { name: 'upload', query: { tab: 'local' } }

  // Check auth in background for all routes — never block navigation
  checkAuth()

  // Landing page: APK users go to their own books (device folders work without the server),
  // authenticated web users go to the catalog
  if (to.name === 'landing' && Capacitor.isNativePlatform()) {
    return { name: 'my-library' }
  }
  if (to.name === 'landing' && isLoggedIn.value) {
    return { name: 'library' }
  }

  // Onboarding redirect: first visit → /welcome (skip for landing, login, legal pages)
  if (
    to.name !== 'welcome' &&
    to.name !== 'login' &&
    to.name !== 'landing' &&
    to.name !== 'car' &&
    to.name !== 'dmca' &&
    localStorage.getItem(STORAGE.ONBOARDED) !== '1'
  ) {
    return { name: 'welcome' }
  }

  return true
})

const routeNavKeyMap: Record<string, string> = {
  login: 'nav.login',
  dashboard: 'nav.home',
  library: 'nav.catalog',
  history: 'nav.history',
  memory: 'memory.title',
  'my-library': 'nav.myLibrary',
  settings: 'nav.settings',
}

router.afterEach(async (to) => {
  // Book detail sets its own title dynamically
  if (to.name === 'book') return
  try {
    const i18n = (await import('./i18n')).default
    const t = i18n.global.t
    const key = routeNavKeyMap[to.name as string]
    const title = key && t(key) !== key ? t(key) : (to.meta.title as string) || ''
    document.title = title ? `${title} — Leerio` : 'Leerio'
  } catch {
    const title = (to.meta.title as string) || ''
    document.title = title ? `${title} — Leerio` : 'Leerio'
  }
})

export default router
