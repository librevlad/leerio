import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

const env = vi.hoisted(() => ({ native: false }))
const api = vi.hoisted(() => ({ getConstants: vi.fn() }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => env.native } }))
vi.mock('../api', () => ({ api }))

beforeEach(() => {
  env.native = false
  vi.resetModules()
  api.getConstants.mockReset()
})

async function youtube() {
  const { useServerFeatures } = await import('./useServerFeatures')
  const { youtube } = useServerFeatures()
  await flushPromises()
  return youtube.value
}

it.each([true, false])('YouTube is offered as the server says: %s', async (able) => {
  api.getConstants.mockResolvedValue({ youtube: able })
  expect(await youtube()).toBe(able)
})

it('is not offered while the server is silent, and is asked about again', async () => {
  api.getConstants.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(await youtube()).toBe(false)
  api.getConstants.mockResolvedValue({ youtube: true })
  await (await import('./useServerFeatures')).useServerFeatures()
  await flushPromises()
  expect(await youtube()).toBe(true)
})

it('is never offered by the app', async () => {
  env.native = true
  api.getConstants.mockResolvedValue({ youtube: true })
  expect(await youtube()).toBe(false)
})
