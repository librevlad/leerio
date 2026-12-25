import path from 'path'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

/** Said by the server of covers and sound that are the same for everyone */
const SHARED = { statuses: [200], headers: { 'X-Leerio-Shared': '1' } }

export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false, // registered in main.ts — web only, never inside the APK
      workbox: {
        // A new build takes over at once: the page moves to it by itself (utils/appUpdate)
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        runtimeCaching: [
          // Answers about a person are not kept here: the worker does not know whose they are
          {
            urlPattern: /\/api\/books\/\d+\/cover/,
            handler: 'CacheFirst',
            options: {
              cacheableResponse: SHARED,
              cacheName: 'cover-cache',
              expiration: { maxEntries: 300, maxAgeSeconds: 604800 },
            },
          },
          {
            urlPattern: /\/api\/audio\/.+\/\d+/,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'audio-cache',
              expiration: { maxEntries: 50, maxAgeSeconds: 604800 },
              networkTimeoutSeconds: 5,
              cacheableResponse: SHARED,
            },
          },
        ],
      },
      manifest: false, // use existing public/manifest.json
    }),
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8000',
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/types.ts', 'src/main.ts'],
      thresholds: { lines: 10 },
    },
  },
})
