/** Leerio Pro on the web: the plan of the server account, sold through Paddle. The app buys in Google Play, see usePro. */
import { computed, readonly, ref } from 'vue'
import { api } from '../api'
import type { User } from '../types'

interface PaddlePrice {
  formattedTotals: { total: string }
  price: { billingCycle: { interval: string; frequency: number } | null }
}

interface Paddle {
  Initialize: (opts: { token: string }) => void
  PricePreview: (opts: {
    items: { priceId: string; quantity: number }[]
  }) => Promise<{ data: { details: { lineItems: PaddlePrice[] } } }>
  Checkout: {
    open: (opts: {
      items: { priceId: string; quantity: number }[]
      customer?: { email: string }
      customData?: { email: string }
      settings: { theme: string; displayMode: string; successUrl: string }
    }) => void
  }
}

declare global {
  interface Window {
    Paddle?: Paddle
  }
}

const plan = ref<Awaited<ReturnType<typeof api.getPaymentPlan>> | null>(null)
/** The server has been asked whether Pro is sold, whatever came of it */
const asked = ref(false)
/** As Paddle writes it for the country of the buyer; `period` is an ISO 8601 one: P1Y */
const price = ref<{ amount: string; period: string } | null>(null)
let script: Promise<Paddle> | null = null

const items = () => [{ priceId: plan.value!.price_id, quantity: 1 }]

function paddle(): Promise<Paddle> {
  script ??= new Promise<Paddle>((resolve, reject) => {
    const el = document.createElement('script')
    el.src = 'https://cdn.paddle.com/paddle/v2/paddle.js'
    el.onload = () => {
      window.Paddle!.Initialize({ token: plan.value!.client_token })
      resolve(window.Paddle!)
    }
    el.onerror = () => {
      el.remove()
      script = null
      reject(new Error('Paddle did not load'))
    }
    document.head.append(el)
  })
  return script
}

export function useWebPro() {
  const canBuy = computed(() => !!plan.value?.price_id && !!plan.value.client_token)
  const freeLimit = computed(() => plan.value?.free_limit)

  async function load() {
    plan.value ??= await api.getPaymentPlan().catch(() => null)
    asked.value = true
  }

  async function loadPrice() {
    await load()
    if (!canBuy.value || price.value) return
    try {
      const { data } = await (await paddle()).PricePreview({ items: items() })
      const [line] = data.details.lineItems
      if (!line) return
      const { interval = '', frequency = 0 } = line.price.billingCycle ?? {}
      price.value = {
        amount: line.formattedTotals.total,
        period: interval && `P${frequency}${interval[0]!.toUpperCase()}`,
      }
    } catch (e) {
      // The checkout names the price itself
      console.warn('[pro] no price from Paddle:', e)
    }
  }

  async function checkout(user: User | null) {
    const { Checkout } = await paddle()
    const buyer = user?.email ? { email: user.email } : undefined
    Checkout.open({
      items: items(),
      customer: buyer,
      customData: buyer,
      settings: {
        theme: 'dark',
        displayMode: 'overlay',
        successUrl: `${window.location.origin}/settings?upgraded=1`,
      },
    })
  }

  return { asked: readonly(asked), canBuy, freeLimit, price: readonly(price), load, loadPrice, checkout }
}
