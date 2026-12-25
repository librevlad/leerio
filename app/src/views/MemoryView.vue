<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { readMemoryData, useLocalData } from '../composables/useLocalData'
import { isCatalogBook } from '../composables/useBookmarks'
import { useBooks } from '../composables/useBooks'
import { useLocalBooks } from '../composables/useLocalBooks'
import { useFileScanner } from '../composables/useFileScanner'
import { usePlayer } from '../composables/usePlayer'
import { collectMemory, searchMemory, type MemoryEntry } from '../utils/memory'
import { deviceBook } from '../utils/deviceBook'
import { shareListening } from '../utils/shareListening'
import { useToast } from '../composables/useToast'
import type { Book } from '../types'

const { t } = useI18n()
const toast = useToast()
const local = useLocalData()
const player = usePlayer()
const { localBooks } = useLocalBooks()
const { fsBooks } = useFileScanner()
const { books: catalog, load: loadCatalog } = useBooks()
const query = ref('')
const loading = ref(true)
const failed = ref(false)
const entries = ref<MemoryEntry[]>([])
const books = new Map<string, Book>()
const matches = computed(() => searchMemory(entries.value, query.value))
const visible = ref(100)

async function collect() {
  const [rows, known] = await Promise.all([readMemoryData(), local.getKnownBooks()])
  books.clear()
  for (const book of [...catalog.value, ...known]) books.set(book.id, book)
  for (const book of [...localBooks.value, ...Object.values(fsBooks.value)]) books.set(book.id, deviceBook(book))
  entries.value = collectMemory(rows, [...books.values()])
}

async function refresh() {
  loading.value = true
  failed.value = false
  try {
    await collect()
  } catch {
    failed.value = true
    return
  } finally {
    loading.value = false
  }
  // Marks that came with sync may be of books this device has never seen
  if (entries.value.some((e) => e.bookId && isCatalogBook(e.bookId) && !books.has(e.bookId))) {
    await loadCatalog()
    await collect().catch(() => {})
  }
}

function canPlay(entry: MemoryEntry) {
  if (!entry.bookId || entry.track === undefined || entry.seconds === undefined) return false
  const book = books.get(entry.bookId)
  return !!book && (book.mp3_count ?? 0) > entry.track
}

async function playMoment(entry: MemoryEntry) {
  if (!canPlay(entry) || !entry.bookId) return
  const book = books.get(entry.bookId)!
  await player.loadBook(book, entry.track, true, entry.seconds)
}

async function share(entry: MemoryEntry) {
  try {
    await shareListening({
      title: entry.title || t('memory.unknownBook'),
      author: entry.author,
      chapter: entry.track === undefined ? '' : t('memory.chapter', { n: entry.track + 1 }),
      seconds: entry.seconds,
      note: entry.text,
    })
  } catch {
    toast.error(t('player.shareError'))
  }
}

onMounted(refresh)
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <h1 class="page-title">{{ t('memory.title') }}</h1>
    <input
      v-model="query"
      class="input-field mt-5 w-full px-4 py-3"
      type="search"
      :placeholder="t('memory.search')"
      :aria-label="t('memory.search')"
      @input="visible = 100"
    />
    <p v-if="loading" class="mt-5 text-(--t3)">{{ t('memory.loading') }}</p>
    <div v-else-if="failed" class="mt-5">
      <p>{{ t('common.loadError') }}</p>
      <button class="btn btn-ghost mt-2 min-h-11" @click="refresh">{{ t('memory.retry') }}</button>
    </div>
    <p v-else-if="!matches.length" class="card mt-5 p-4 text-[13px] text-(--t3)">
      {{ query ? t('memory.noResults') : t('memory.empty') }}
    </p>
    <div v-else class="mt-5 space-y-3">
      <article v-for="entry in matches.slice(0, visible)" :key="entry.id" class="card space-y-2 p-4">
        <p class="text-[11px] font-semibold text-(--accent)">{{ t('memory.' + entry.kind) }}</p>
        <router-link
          v-if="entry.bookId"
          :to="{ name: 'book', params: { id: entry.bookId } }"
          class="font-semibold text-(--t1)"
        >
          {{ entry.title || t('memory.unknownBook') }}
        </router-link>
        <p v-else class="font-semibold text-(--t1)">{{ entry.title || t('memory.unknownBook') }}</p>
        <p v-if="entry.author" class="text-[12px] text-(--t3)">{{ entry.author }}</p>
        <p v-if="entry.track !== undefined" class="text-[12px] text-(--t3)">
          {{ t('memory.chapter', { n: entry.track + 1 }) }} · {{ player.formatTime(entry.seconds ?? 0) }}
        </p>
        <p v-if="entry.text" class="text-[14px] break-words whitespace-pre-wrap text-(--t2)">{{ entry.text }}</p>
        <div class="flex flex-wrap gap-2">
          <button v-if="canPlay(entry)" class="btn btn-primary min-h-11 text-[12px]" @click="playMoment(entry)">
            {{ t('memory.playMoment') }}
          </button>
          <button class="btn btn-ghost min-h-11 text-[12px]" @click="share(entry)">{{ t('book.share') }}</button>
        </div>
      </article>
      <button
        v-if="matches.length > visible"
        class="btn btn-ghost min-h-11 w-full justify-center"
        @click="visible += 100"
      >
        {{ t('memory.more') }}
      </button>
    </div>
  </div>
</template>
