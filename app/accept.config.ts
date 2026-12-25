import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './e2e/walk', testMatch: /accept5/, workers: 1, retries: 0, outputDir: '/tmp/results', expect: { timeout: 10_000 },
  use: { baseURL: 'http://localhost:8000', locale: 'ru-RU' },
  projects: [{ name: 'phone', use: { ...devices['Pixel 5'], viewport: { width: 393, height: 852 } } }],
})
