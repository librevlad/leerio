import { ref, computed } from 'vue'
import { api } from '../api'
import i18n from '../i18n'
import type { Category } from '../types'
import { STORAGE } from '../constants/storage'

/** The colors of the last visit, for a start without a connection */
function lastSeen(): Category[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(STORAGE.CATEGORIES) || '[]')
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

const categories = ref<Category[]>(lastSeen())
const loaded = ref(false)

/** The server's name for the books a person has uploaded */
const OWN_BOOKS = 'My Books'

const FALLBACK_COLOR = '#94a3b8'
const FALLBACK_GRADIENT = 'linear-gradient(135deg, #334155 0%, #64748b 100%)'

export function useCategories() {
  async function load() {
    if (loaded.value) return
    try {
      categories.value = await api.getCategories()
      loaded.value = true
      localStorage.setItem(STORAGE.CATEGORIES, JSON.stringify(categories.value))
    } catch {
      /* keep existing */
    }
  }

  const byName = computed(() => {
    const map: Record<string, Category> = {}
    for (const c of categories.value) map[c.name] = c
    return map
  })

  function color(name: string): string {
    return byName.value[name]?.color ?? FALLBACK_COLOR
  }

  function gradient(name: string): string {
    return byName.value[name]?.gradient ?? FALLBACK_GRADIENT
  }

  const label = (name: string) => (name === OWN_BOOKS ? i18n.global.t('library.ownBooks') : name)

  return { categories, load, label, color, gradient, FALLBACK_COLOR, FALLBACK_GRADIENT }
}
