import { defineConfig, devices } from '@playwright/test'
const at = (name: string, use: object) => ({ name, use })
export default defineConfig({
  testDir: './e2e/walk', timeout: 90_000, workers: 4, fullyParallel: true, retries: 0, outputDir: '/tmp/results',
  expect: { timeout: 8000 },
  use: { baseURL: process.env.E2E_BASE_URL, locale: 'ru-RU', timezoneId: 'Europe/Kiev', actionTimeout: 8000 },
  projects: [
    at('phone', { ...devices['Pixel 5'], viewport: { width: 393, height: 852 } }),
    at('desktop', { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }),
  ],
})
