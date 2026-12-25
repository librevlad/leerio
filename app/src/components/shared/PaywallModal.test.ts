import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const play = {
  getEntitlement: vi.fn(() => Promise.resolve({ available: false })),
  getOffers: vi.fn(() => Promise.resolve({ available: false })),
  purchase: vi.fn(() => Promise.resolve({ status: 'purchased', active: true })),
  manage: vi.fn(),
  addListener: vi.fn(() => Promise.resolve({ remove: vi.fn() })),
}

const env = vi.hoisted(() => ({ native: true }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native },
  registerPlugin: () => play,
}))
const api = { getPaymentPlan: vi.fn() }
vi.mock('../../api', () => ({ apiUrl: (path: string) => path, api }))
vi.mock('../../composables/useAuth', () => ({ useAuth: () => ({ user: { value: null } }) }))
const layer = vi.fn()
vi.mock('../../composables/useBackLayers', () => ({ useBackLayer: layer }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() }
vi.mock('../../composables/useToast', () => ({ useToast: () => toast }))
vi.mock('../../composables/useTelemetry', () => ({ useTracking: () => ({ track: vi.fn() }) }))

const phase = (price: string, micros: number, period: string, cycles = 0) => ({
  price,
  priceMicros: micros,
  currency: 'USD',
  period,
  cycles,
})

/** Plans as Play returned them last time (the cache the app starts from) */
function cachePlans() {
  localStorage.setItem(
    'leerio_pro',
    JSON.stringify({
      active: false,
      offers: [
        { basePlanId: 'monthly', phases: [phase('1,99 $', 1_990_000, 'P1M')] },
        {
          basePlanId: 'yearly',
          offerId: 'trial',
          phases: [phase('Бесплатно', 0, 'P1W', 1), phase('14,99 $', 14_990_000, 'P1Y')],
        },
      ],
    }),
  )
}

async function mountPaywall(reason?: 'books' | 'narration') {
  vi.resetModules()
  localStorage.setItem('leerio_locale', 'ru')
  const { default: i18n } = await import('../../i18n')
  const { default: PaywallModal } = await import('./PaywallModal.vue')
  return mount(PaywallModal, {
    props: { open: true, reason },
    global: { plugins: [i18n], stubs: { teleport: true, transition: false }, directives: { ripple: {} } },
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  env.native = true
})

describe('PaywallModal in the app (Google Play)', () => {
  it('shows the Play plans, yearly with the free week first, and the renewal terms', async () => {
    cachePlans()
    const w = await mountPaywall('books')
    const text = w.text()
    expect(text).toContain('Leerio Pro')
    expect(text).toContain('Бесплатно — до 5 книг')
    const plans = w.findAll('button').filter((b) => /в (год|месяц)/.test(b.text()))
    expect(plans.map((b) => b.text())).toEqual([
      expect.stringMatching(/Год.*14,99 \$ в год.*7 дней бесплатно/),
      expect.stringMatching(/Месяц.*1,99 \$ в месяц/),
    ])
    expect(text).toContain('Попробовать бесплатно')
    expect(text).toContain('7 дней бесплатно, затем 14,99 $ в год. Подписка продлевается сама')
  })

  it('buys the chosen plan and closes', async () => {
    cachePlans()
    const w = await mountPaywall('narration')
    expect(w.text()).toContain('Бесплатно — первая глава')
    await w
      .findAll('button')
      .find((b) => b.text().startsWith('Месяц'))!
      .trigger('click')
    const buy = w.findAll('button').find((b) => b.text() === 'Оформить Pro')!
    await buy.trigger('click')
    await flushPromises()
    expect(play.purchase).toHaveBeenCalledWith({ productId: 'leerio_pro', basePlanId: 'monthly', offerId: undefined })
    expect(toast.success).toHaveBeenCalled()
    expect(w.emitted('close')).toBeTruthy()
  })

  it('says Play is unavailable when there are no plans', async () => {
    const w = await mountPaywall()
    expect(w.text()).toContain('Google Play сейчас недоступен')
    expect(w.findAll('button').some((b) => b.text() === 'Оформить Pro')).toBe(false)
  })
})

describe('PaywallModal on the web (Paddle)', () => {
  const paddle = {
    Initialize: vi.fn(),
    PricePreview: vi.fn(),
    Checkout: { open: vi.fn() },
  }
  const sold = { price_id: 'pri_1', client_token: 'live_1', free_limit: 5 }
  const button = (w: Awaited<ReturnType<typeof mountPaywall>>, text: string) =>
    w.findAll('button').find((b) => b.text() === text)

  beforeEach(() => {
    env.native = false
    api.getPaymentPlan.mockResolvedValue(sold)
    paddle.PricePreview.mockResolvedValue({
      data: {
        details: {
          lineItems: [
            { formattedTotals: { total: '19,99 €' }, price: { billingCycle: { interval: 'year', frequency: 1 } } },
          ],
        },
      },
    })
    // Paddle's script "loads" at once
    vi.spyOn(document.head, 'append').mockImplementation((script) => {
      window.Paddle = paddle
      ;(script as HTMLScriptElement).onload!(new Event('load'))
    })
  })

  it('opened by choice: the price of Paddle and the purchase, not a word of a limit', async () => {
    const w = await mountPaywall()
    await flushPromises()
    expect(paddle.Initialize).toHaveBeenCalledWith({ token: 'live_1' })
    expect(w.get('[data-testid="price"]').text()).toBe('19,99 € в год')
    expect(w.text()).not.toContain('лимит')
    await button(w, 'Оформить Pro')!.trigger('click')
    await flushPromises()
    expect(paddle.Checkout.open).toHaveBeenCalledWith(
      expect.objectContaining({ items: [{ priceId: 'pri_1', quantity: 1 }] }),
    )
    expect(w.emitted('close')).toBeTruthy()
  })

  it('no price from Paddle: none is made up, Pro can still be bought', async () => {
    paddle.PricePreview.mockRejectedValue(new Error('no'))
    const w = await mountPaywall()
    await flushPromises()
    expect(w.find('[data-testid="price"]').exists()).toBe(false)
    expect(button(w, 'Оформить Pro')).toBeDefined()
  })

  it('Pro is not sold: only the limit that was reached is named', async () => {
    api.getPaymentPlan.mockResolvedValue({ price_id: '', client_token: '', free_limit: 7 })
    const w = await mountPaywall('books')
    await flushPromises()
    expect(w.text()).toContain('Достигнут бесплатный лимит: 7 книг')
    expect(w.text()).not.toContain('Pro')
  })
})

it('a touch beside it closes it', async () => {
  const w = await mountPaywall()
  await w.get('.backdrop-blur-sm').trigger('click')
  expect(w.emitted('close')).toBeTruthy()
})

it('the system "Back" closes it', async () => {
  const w = await mountPaywall()
  const [isOpen, close] = layer.mock.calls[0]!
  expect(isOpen()).toBe(true)
  close()
  expect(w.emitted('close')).toBeTruthy()
})
