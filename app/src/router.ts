import { watch } from 'vue'
import { createRouter, createWebHistory, type RouteLocationNormalizedLoaded } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { useAuth } from './composables/useAuth'
import { installBackLayers } from './composables/useBackLayers'
import { STORAGE } from './constants/storage'
import i18n from './i18n'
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
      meta: { public: true, title: 'welcome.title' },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true, title: 'nav.login' },
    },
    {
      path: '/',
      name: 'landing',
      component: () => import('./views/LandingView.vue'),
      meta: { public: true, title: 'landing.subtitle' },
    },
    {
      path: '/library',
      name: 'library',
      component: () => import('./views/LibraryView.vue'),
      meta: { title: 'nav.catalog', public: true },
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
      meta: { title: 'memory.title', public: true },
    },
    {
      path: '/collections',
      name: 'collections',
      component: () => import('./views/CollectionsView.vue'),
      meta: { title: 'collections.title', public: true },
    },
    {
      path: '/collections/:id',
      name: 'collection',
      component: () => import('./views/CollectionView.vue'),
      meta: { title: 'collections.title', public: true },
    },
    {
      path: '/history',
      name: 'history',
      component: () => import('./views/HistoryView.vue'),
      meta: { title: 'nav.history' },
    },
    {
      path: '/my-library',
      name: 'my-library',
      component: () => import('./views/MyLibraryView.vue'),
      meta: { title: 'myLibrary.title' },
    },
    {
      path: '/my-books',
      redirect: '/my-library',
    },
    {
      path: '/upload',
      name: 'upload',
      component: () => import('./views/UploadView.vue'),
      meta: { title: 'upload.title', public: true },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./views/SettingsView.vue'),
      meta: { title: 'nav.settings', public: true },
    },
    {
      path: '/scan-results',
      name: 'scan-results',
      component: () => import('./views/ScanResultsView.vue'),
      meta: { title: 'fab.scan', public: true },
    },
    {
      path: '/cloud',
      name: 'cloud',
      component: () => import('./views/CloudView.vue'),
      meta: { title: 'cloud.title', public: true },
    },
    {
      path: '/narrate',
      name: 'narrate',
      component: () => import('./views/NarrateView.vue'),
      meta: { title: 'narrate.title', public: true },
    },
    {
      path: '/youtube-import',
      name: 'youtube-import',
      component: () => import('./views/YouTubeImportView.vue'),
      meta: { title: 'upload.tabYouTube' },
    },
    {
      path: '/car',
      name: 'car',
      component: () => import('./views/CarModeView.vue'),
      meta: { public: true, title: 'player.carMode' },
    },
    {
      path: '/legal/dmca',
      name: 'dmca',
      component: () => import('./views/DmcaView.vue'),
      meta: { public: true, title: 'dmca.title' },
    },
    {
      path: '/:pathMatch(.*)*',
      component: () => import('./views/NotFoundView.vue'),
      meta: { public: true, title: 'notFound.title' },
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

/** `meta.title` is a key of the locales */
function nameTab({ meta }: RouteLocationNormalizedLoaded) {
  // The page of a book names the tab after the book
  if (meta.title) document.title = `${i18n.global.t(meta.title as string)} — Leerio`
}

router.afterEach(nameTab)
watch(i18n.global.locale, () => nameTab(router.currentRoute.value))

export default router
