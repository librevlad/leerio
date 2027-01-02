<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api, coverUrl } from '../api'
import { STATUS_LABELS } from '../constants/bookStatus'
import type { HistoryEntry } from '../types'
import FilterChips from '../components/shared/FilterChips.vue'
import SearchInput from '../components/shared/SearchInput.vue'
import EmptyState from '../components/shared/EmptyState.vue'
import PullIndicator from '../components/shared/PullIndicator.vue'
import {
  IconStar,
  IconInbox,
  IconPlay,
  IconSmartphone,
  IconCheck,
  IconPause,
  IconXCircle,
  IconSync,
  IconTrash,
  IconDownload,
  IconMusic,
} from '../components/shared/icons'
import { useAuth } from '../composables/useAuth'
import { useNetwork } from '../composables/useNetwork'
import { useToast } from '../composables/useToast'
import { ApiError } from '../utils/apiError'
import { errorText } from '../utils/errorText'
import { timeOf } from '../utils/serverTime'
import { usePullToRefresh } from '../composables/usePullToRefresh'

const { t, locale } = useI18n()
const router = useRouter()
const { isLoggedIn } = useAuth()
const { isOnline } = useNetwork()
const toast = useToast()
const entries = ref<HistoryEntry[]>([])
const loading = ref(true)
const error = ref<unknown>(null)
const search = ref('')
const actionFilter = ref('')
const coverErrors = reactive(new Set<string>())

const actions = computed(() => [
  { key: '', label: t('history.filterAll') },
  { key: 'inbox', label: t('history.filterAdded') },
  { key: 'listen', label: t(STATUS_LABELS.reading) },
  { key: 'phone', label: t('history.filterPhone') },
  { key: 'done', label: t(STATUS_LABELS.done) },
  { key: 'pause', label: t(STATUS_LABELS.paused) },
  { key: 'reject', label: t(STATUS_LABELS.rejected) },
  { key: 'rated', label: t('history.filterRated') },
  { key: 'move', label: t('history.filterMoved') },
])
/** Kinds of entries there are: a filter that finds nothing is not offered */
const kinds = ref<string[]>([])
const filters = computed(() => actions.value.filter((a) => !a.key || kinds.value.includes(a.key)))
const actionLabel = (e: HistoryEntry) => actions.value.find((a) => a.key && a.key === e.action)?.label ?? e.action_label

const actionIcon: Record<string, unknown> = {
  inbox: IconInbox,
  listen: IconPlay,
  phone: IconSmartphone,
  done: IconCheck,
  pause: IconPause,
  reject: IconXCircle,
  rated: IconStar,
  relisten: IconSync,
  move: IconInbox,
  undo: IconSync,
  delete: IconTrash,
  download: IconDownload,
}

const actionColor: Record<string, { bg: string; fg: string }> = {
  inbox: { bg: 'rgba(34, 211, 238, 0.1)', fg: '#22d3ee' },
  listen: { bg: 'rgba(192, 132, 252, 0.1)', fg: '#c084fc' },
  phone: { bg: 'rgba(96, 165, 250, 0.1)', fg: '#60a5fa' },
  done: { bg: 'rgba(52, 211, 153, 0.1)', fg: '#34d399' },
  pause: { bg: 'rgba(250, 204, 21, 0.1)', fg: '#facc15' },
  reject: { bg: 'rgba(248, 113, 113, 0.1)', fg: '#f87171' },
  rated: { bg: 'rgba(251, 191, 36, 0.1)', fg: '#fbbf24' },
  relisten: { bg: 'rgba(34, 211, 238, 0.1)', fg: '#22d3ee' },
  move: { bg: 'rgba(148, 163, 184, 0.1)', fg: '#94a3b8' },
  undo: { bg: 'rgba(148, 163, 184, 0.1)', fg: '#94a3b8' },
  delete: { bg: 'rgba(248, 113, 113, 0.1)', fg: '#f87171' },
  download: { bg: 'rgba(148, 163, 184, 0.1)', fg: '#94a3b8' },
}

const fallbackColor = { bg: 'rgba(148, 163, 184, 0.1)', fg: '#94a3b8' }

async function loadKinds() {
  kinds.value = await api.getHistoryActions().catch(() => kinds.value)
  if (actionFilter.value && !kinds.value.includes(actionFilter.value)) actionFilter.value = ''
}

async function loadHistory() {
  loading.value = true
  try {
    const params: Record<string, string> = {}
    if (actionFilter.value) params.action = actionFilter.value
    if (search.value) params.search = search.value
    entries.value = await api.getHistory(params)
    error.value = null
  } catch (e) {
    entries.value = []
    error.value = e
  } finally {
    loading.value = false
  }
}

const removing = new Set<number>()
async function remove(entry: HistoryEntry) {
  if (removing.has(entry.id)) return
  removing.add(entry.id)
  try {
    await api.deleteHistoryEntry(entry.id)
    entries.value = entries.value.filter((e) => e.id !== entry.id)
    void loadKinds()
    toast.success(t('history.deleted'), { label: t('common.undo'), run: () => void restore(entry) })
  } catch (e) {
    toast.error(errorText(e))
  } finally {
    removing.delete(entry.id)
  }
}

async function restore(entry: HistoryEntry) {
  try {
    await api.restoreHistoryEntry(entry.id)
    if (isOnline.value) return void (await refresh())
    // It waits to be sent; the list cannot be read anew
    entries.value = [...entries.value, entry].sort((a, b) => timeOf(b.ts) - timeOf(a.ts))
  } catch (e) {
    const isGone = e instanceof ApiError && e.status === 404
    toast.error(errorText(e), isGone ? undefined : { label: t('common.undo'), run: () => void restore(entry) })
  }
}

async function clear() {
  if (!confirm(t('history.clearConfirm'))) return
  try {
    await api.clearHistory()
    entries.value = []
    kinds.value = []
    actionFilter.value = ''
  } catch (e) {
    toast.error(errorText(e))
  }
}

async function refresh() {
  await Promise.all([loadHistory(), loadKinds()])
}
const { refreshing, pullProgress } = usePullToRefresh(refresh)

onMounted(refresh)
let searchTimeout: ReturnType<typeof setTimeout> | null = null
let mounted = true
watch(search, () => {
  if (searchTimeout) clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    if (mounted) loadHistory()
  }, 300)
})
watch(actionFilter, loadHistory)
onUnmounted(() => {
  mounted = false
  if (searchTimeout) clearTimeout(searchTimeout)
})

// Group entries by date
const grouped = computed(() => {
  const groups: { date: string; entries: HistoryEntry[] }[] = []
  let currentDate = ''
  for (const e of entries.value) {
    const d = new Date(timeOf(e.ts)).toLocaleDateString(locale.value, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
    if (d !== currentDate) {
      currentDate = d
      groups.push({ date: d, entries: [] })
    }
    groups[groups.length - 1]!.entries.push(e)
  }
  return groups
})

function formatTime(ts: string): string {
  return new Date(timeOf(ts)).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div>
    <PullIndicator :progress="pullProgress" :refreshing="refreshing" />

    <!-- Header -->
    <div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
      <div>
        <div class="flex min-h-11 items-center gap-3">
          <h1 class="page-title">{{ t('history.title') }}</h1>
          <button v-if="entries.length" class="btn btn-ghost ml-auto min-h-11 sm:ml-0" @click="clear">
            {{ t('history.clear') }}
          </button>
        </div>
        <p v-if="!loading && !error && entries.length" class="mt-1 text-[13px] text-(--t3)">
          <span class="font-bold text-(--accent)">{{ entries.length }}</span>
          {{ t('plural.entry', entries.length) }}
        </p>
      </div>
      <SearchInput
        v-if="loading || entries.length || search || actionFilter"
        v-model="search"
        :placeholder="t('history.search')"
        class="w-full sm:w-56"
      />
    </div>

    <!-- Filters -->
    <FilterChips v-if="filters.length > 2" v-model="actionFilter" class="fade-mask-r mb-6" :options="filters" />

    <!-- Loading -->
    <div v-if="loading" class="space-y-3">
      <div v-for="i in 6" :key="i" class="skeleton h-16" />
    </div>

    <!-- Grouped timeline -->
    <div v-else-if="grouped.length" class="fade-in space-y-8">
      <div v-for="group in grouped" :key="group.date">
        <h3 class="mb-3 text-[12px] font-bold text-(--t3)">{{ group.date }}</h3>
        <div class="space-y-2">
          <div
            v-for="(e, i) in group.entries"
            :key="e.id"
            class="stagger-item card flex items-center gap-3 py-2 pr-1 pl-3.5"
            data-testid="history-entry"
            :style="{ animationDelay: `${i * 50}ms` }"
          >
            <!-- Action icon -->
            <div
              class="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg"
              :style="{
                background: (actionColor[e.action] || fallbackColor).bg,
                color: (actionColor[e.action] || fallbackColor).fg,
              }"
            >
              <component :is="actionIcon[e.action] || IconInbox" :size="16" />
            </div>

            <!-- Book cover -->
            <div v-if="e.book_id" class="h-10 w-10 flex-shrink-0 overflow-hidden rounded-lg">
              <img
                v-if="!coverErrors.has(e.book_id)"
                :src="coverUrl(e.book_id)"
                :alt="e.book"
                class="h-full w-full object-cover"
                @error="coverErrors.add(e.book_id)"
              />
              <div v-else class="flex h-full w-full items-center justify-center" style="background: var(--accent-bg)">
                <IconMusic :size="14" class="text-(--t3)" />
              </div>
            </div>

            <!-- Content -->
            <div class="min-w-0 flex-1">
              <div class="mb-0.5 flex items-center gap-2">
                <span class="text-[12px] font-semibold" :style="{ color: (actionColor[e.action] || fallbackColor).fg }">
                  {{ actionLabel(e) }}
                </span>
                <span v-if="e.rating" class="flex gap-0.5 text-amber-400/60">
                  <IconStar v-for="s in e.rating" :key="s" :size="11" />
                </span>
              </div>
              <router-link
                v-if="e.book_id"
                :to="`/book/${e.book_id}`"
                class="block truncate py-1 text-[13px] font-medium text-(--t2) no-underline transition-colors hover:text-(--t1)"
              >
                {{ e.book }}
              </router-link>
              <p v-else class="truncate text-[13px] font-medium text-(--t2)">{{ e.book }}</p>
            </div>

            <!-- Time -->
            <span class="flex-shrink-0 text-[11px] whitespace-nowrap text-(--t3)">
              {{ formatTime(e.ts) }}
            </span>
            <button
              class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t3) hover:bg-red-500/15 hover:text-red-400"
              :aria-label="t('common.delete')"
              @click="remove(e)"
            >
              <IconTrash :size="14" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <EmptyState
      v-else-if="!isLoggedIn"
      :title="t('errors.signIn')"
      :action-label="t('nav.login')"
      @action="router.push('/login')"
    />

    <EmptyState v-else-if="error" :title="errorText(error)" :action-label="t('common.retry')" @action="refresh" />

    <EmptyState v-else-if="search || actionFilter" :title="t('global.noResults')" />

    <EmptyState v-else :title="t('history.emptyTitle')" />
  </div>
</template>
