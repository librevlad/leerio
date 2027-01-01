<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useBackLayer } from '../composables/useBackLayers'
import { useBooks } from '../composables/useBooks'
import { useCategories } from '../composables/useCategories'
import BookCard from '../components/shared/BookCard.vue'
import { IconWifiOff } from '../components/shared/icons'
import EmptyState from '../components/shared/EmptyState.vue'
import PullIndicator from '../components/shared/PullIndicator.vue'
import { useNetwork } from '../composables/useNetwork'
import { usePullToRefresh } from '../composables/usePullToRefresh'
import { errorText } from '../utils/errorText'
import { matchesQuery } from '../utils/search'
import { STATUS_LABELS } from '../constants/bookStatus'
import type { BookStatusValue } from '../types'
import AddBookFab from '../components/library/AddBookFab.vue'

const route = useRoute()
const { t } = useI18n()
const router = useRouter()
const { books, loading, error, load, categories } = useBooks()
const { label: categoryLabel } = useCategories()

const search = ref((route.query.q as string) || '')
const category = ref((route.query.category as string) || '')
const statusFilter = ref<BookStatusValue | ''>((route.query.status as BookStatusValue) || '')
const showStatusMenu = ref(false)
useBackLayer(
  () => showStatusMenu.value,
  () => (showStatusMenu.value = false),
)

const PAGE_SIZE = 40
/** Kept with the page's place in the history: "Back" finds as many books as were shown */
const visibleCount = ref<number>(history.state?.shown ?? PAGE_SIZE)
watch(visibleCount, (shown) => history.replaceState({ ...history.state, shown }, ''))
/** What is searched for: spaces alone are nothing */
const query = computed(() => search.value.trim())

const categoryCounts = computed(() => {
  const counts: Record<string, number> = {}
  for (const b of books.value) {
    counts[b.category] = (counts[b.category] || 0) + 1
  }
  return counts
})

const hasActiveFilters = computed(() => query.value !== '' || category.value !== '' || statusFilter.value !== '')

const { onReconnect, saidByBar } = useNetwork()
onMounted(load)
onReconnect(() => void load())

function syncQuery() {
  const params: Record<string, string> = {}
  if (category.value) params.category = category.value
  if (statusFilter.value) params.status = statusFilter.value
  if (query.value) params.q = query.value
  router.replace({ query: params })
}

watch([category, statusFilter, query], () => {
  visibleCount.value = PAGE_SIZE
  syncQuery()
  window.scrollTo({ top: 0, behavior: 'smooth' })
})

const filtered = computed(() => {
  let result = books.value
  if (category.value) {
    result = result.filter((b) => b.category === category.value)
  }
  if (statusFilter.value) {
    result = result.filter((b) => b.book_status === statusFilter.value)
  }
  return result.filter((b) => matchesQuery(query.value, b.title, b.author, b.reader, b.folder))
})

const visibleBooks = computed(() => filtered.value.slice(0, visibleCount.value))
const hasMore = computed(() => visibleCount.value < filtered.value.length)

// Status counts from actual book_status field (consistent with filter)
const statusCounts = computed(() => {
  const all = books.value
  return {
    reading: all.filter((b) => b.book_status === 'reading').length,
    done: all.filter((b) => b.book_status === 'done').length,
  }
})

// Status pills with live counts
const statusPills = computed<{ value: BookStatusValue | ''; label: string; count?: number }[]>(() => [
  { value: '', label: t('library.filterAll') },
  { value: 'reading', label: t(STATUS_LABELS.reading), count: statusCounts.value.reading },
  { value: 'want_to_read', label: t(STATUS_LABELS.want_to_read) },
  { value: 'done', label: t(STATUS_LABELS.done), count: statusCounts.value.done },
  { value: 'paused', label: t(STATUS_LABELS.paused) },
  { value: 'rejected', label: t(STATUS_LABELS.rejected) },
])

function selectStatus(value: BookStatusValue | '') {
  statusFilter.value = value
  showStatusMenu.value = false
}

function resetFilters() {
  search.value = ''
  category.value = ''
  statusFilter.value = ''
  visibleCount.value = PAGE_SIZE
}

function showMore() {
  visibleCount.value += PAGE_SIZE
}

const { refreshing, pullProgress } = usePullToRefresh(load)

// Auto-load more on scroll (intersection observer)
const loadMoreRef = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

onMounted(() => {
  observer = new IntersectionObserver(
    (entries) => {
      if (entries[0]?.isIntersecting && hasMore.value) showMore()
    },
    { rootMargin: '200px' },
  )
})

onUnmounted(() => observer?.disconnect())

watch(loadMoreRef, (el) => {
  if (!observer) return
  observer.disconnect()
  if (el) observer.observe(el)
})
</script>

<template>
  <div>
    <PullIndicator :progress="pullProgress" :refreshing="refreshing" />

    <!-- Header -->
    <div class="mb-4">
      <h1 class="page-title">{{ t('library.title') }}</h1>
    </div>

    <!-- Search -->
    <div class="mb-3">
      <input
        v-model="search"
        type="search"
        :placeholder="t('library.search')"
        :aria-label="t('library.search')"
        class="input-field min-h-[44px] w-full rounded-xl px-4 py-3 text-[13px]"
      />
    </div>

    <!-- Category pills -->
    <div class="scrollbar-hide fade-mask-r mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
      <button
        class="flex min-h-[44px] flex-shrink-0 cursor-pointer items-center rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors"
        :class="
          category === ''
            ? 'border-white/10 bg-white/[0.08] text-(--t1)'
            : 'border-transparent bg-transparent text-(--t3) hover:bg-white/5 hover:text-(--t2)'
        "
        :aria-pressed="category === ''"
        @click="category = ''"
      >
        {{ t('library.filterAll') }}
      </button>
      <button
        v-for="cat in categories.filter((c) => categoryCounts[c])"
        :key="cat"
        class="flex min-h-[44px] flex-shrink-0 cursor-pointer items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors"
        :class="
          category === cat
            ? 'border-white/10 bg-white/[0.08] text-(--t1)'
            : 'border-transparent bg-transparent text-(--t3) hover:bg-white/5 hover:text-(--t2)'
        "
        :aria-pressed="category === cat"
        @click="category = cat"
      >
        {{ categoryLabel(cat) }}
        <span class="text-[10px] text-(--t3)">{{ categoryCounts[cat] || 0 }}</span>
      </button>
    </div>

    <!-- Status dropdown -->
    <div class="relative mb-5 inline-block">
      <button
        class="flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors"
        :class="
          statusFilter
            ? 'border-white/10 bg-white/[0.08] text-(--t1)'
            : 'border-transparent text-(--t3) hover:bg-white/5 hover:text-(--t2)'
        "
        :aria-expanded="showStatusMenu"
        aria-controls="catalog-status-options"
        @click="showStatusMenu = !showStatusMenu"
      >
        {{ statusFilter ? statusPills.find((p) => p.value === statusFilter)?.label : t('library.filterStatus') }}
        <span class="text-[10px] text-(--t3)">▾</span>
      </button>
      <div
        v-if="showStatusMenu"
        id="catalog-status-options"
        class="absolute top-full left-0 z-20 mt-1 rounded-xl border border-(--border) p-1"
        style="background: var(--card-solid)"
      >
        <button
          v-for="sp in statusPills"
          :key="sp.value"
          class="block min-h-11 w-full cursor-pointer rounded-lg border-0 bg-transparent px-3 py-2 text-left text-[12px] whitespace-nowrap transition-colors"
          :class="statusFilter === sp.value ? 'text-(--accent)' : 'text-(--t2) hover:bg-white/5'"
          :aria-pressed="statusFilter === sp.value"
          @click="selectStatus(sp.value)"
        >
          {{ sp.label }}
          <span v-if="sp.count" class="ml-1 text-[10px] text-(--t3)">{{ sp.count }}</span>
        </button>
      </div>
    </div>

    <!-- Status menu overlay -->
    <div v-if="showStatusMenu" class="fixed inset-0 z-10" @click="showStatusMenu = false" />

    <!-- Active filter summary -->
    <div v-if="hasActiveFilters && !loading" class="mb-4 flex items-center gap-2 text-[12px] text-(--t3)">
      <span>
        {{ t('library.found') }} <span class="font-bold text-(--t1)">{{ filtered.length }}</span>
        {{ t('plural.book', filtered.length) }}
      </span>
      <span v-if="category" class="rounded-full bg-white/[0.06] px-2 py-0.5">{{ categoryLabel(category) }}</span>
      <span v-if="statusFilter" class="rounded-full bg-white/[0.06] px-2 py-0.5">
        {{ statusPills.find((p) => p.value === statusFilter)?.label }}
      </span>
      <span v-if="query" class="rounded-full bg-white/[0.06] px-2 py-0.5">&laquo;{{ query }}&raquo;</span>
      <button class="ml-1 min-h-11 cursor-pointer text-(--accent) hover:underline" @click="resetFilters">
        {{ t('library.reset') }}
      </button>
    </div>

    <!-- Loading skeletons -->
    <div v-if="loading && !books.length" class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <div v-for="i in 8" :key="i">
        <div class="skeleton h-28 rounded-t-xl rounded-b-none" />
        <div class="skeleton h-44 rounded-t-none rounded-b-xl border-t-0" />
      </div>
    </div>

    <div v-else-if="filtered.length" class="fade-in">
      <!-- Grid view -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <BookCard
          v-for="(book, i) in visibleBooks"
          :key="book.id"
          :book="book"
          class="stagger-item"
          :style="{ animationDelay: `${Math.min(i, 11) * 40}ms` }"
        />
      </div>
      <!-- Infinite scroll trigger -->
      <div v-if="hasMore" ref="loadMoreRef" class="mt-6 flex justify-center py-4">
        <div class="flex items-center gap-3 text-[12px] text-(--t3)">
          <div class="h-1 w-20 overflow-hidden rounded-full bg-white/[0.06]">
            <div
              class="h-full rounded-full bg-(--accent) transition-all duration-300"
              :style="{ width: `${(visibleCount / filtered.length) * 100}%` }"
            />
          </div>
          <span class="tabular-nums">{{ visibleCount }} {{ t('library.of') }} {{ filtered.length }}</span>
        </div>
      </div>
    </div>

    <EmptyState
      v-else-if="error"
      :icon="IconWifiOff"
      :title="saidByBar() ? undefined : errorText(error)"
      :action-label="t('common.retry')"
      @action="load"
    />

    <EmptyState
      v-else
      :title="t('library.notFound')"
      :action-label="t('library.resetFilters')"
      @action="resetFilters"
    />

    <AddBookFab />
  </div>
</template>
