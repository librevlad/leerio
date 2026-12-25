<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useKnownBooks } from '../composables/useKnownBooks'
import { useRecords } from '../composables/useRecords'
import { useToast } from '../composables/useToast'
import type { Collection } from '../types'
import CoverThumb from '../components/shared/CoverThumb.vue'
import EmptyState from '../components/shared/EmptyState.vue'
import { IconLibrary, IconPlus } from '../components/shared/icons'

const COVERS = 4

const { t } = useI18n()
const router = useRouter()
const toast = useToast()
const records = useRecords()
const { books, loadSeen, loadCatalog } = useKnownBooks()

const collections = ref<Collection[]>([])
const loading = ref(true)
const failed = ref(false)
const name = ref('')

async function load() {
  try {
    collections.value = (await records.getCollections()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
    failed.value = false
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}
watch(records.version, load, { immediate: true })
void loadSeen().catch(() => {})
void loadCatalog()

const rows = computed(() =>
  collections.value.map((col) => ({
    ...col,
    covers: col.books.flatMap((id) => books.value.get(id) ?? []).slice(0, COVERS),
  })),
)

async function create() {
  const title = name.value.trim()
  if (!title) return
  try {
    const { id } = await records.addCollection(title)
    name.value = ''
    await router.push({ name: 'collection', params: { id } })
  } catch {
    toast.error(t('book.recordError'))
  }
}
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <h1 class="page-title">{{ t('collections.title') }}</h1>
    <form class="mt-5 flex gap-2" @submit.prevent="create">
      <input
        v-model="name"
        type="text"
        maxlength="100"
        class="input-field min-h-11 min-w-0 flex-1 px-3.5"
        :placeholder="t('collections.new')"
        :aria-label="t('collections.new')"
      />
      <button type="submit" class="btn btn-primary min-h-11" :disabled="!name.trim()" :aria-label="t('book.add')">
        <IconPlus :size="16" />
      </button>
    </form>

    <EmptyState v-if="failed" :title="t('common.loadError')" :action-label="t('common.retry')" @action="load" />
    <EmptyState v-else-if="!loading && !rows.length" :icon="IconLibrary" :title="t('collections.empty')" />
    <div v-else class="mt-4 space-y-0.5">
      <router-link
        v-for="col in rows"
        :key="col.id"
        :to="{ name: 'collection', params: { id: col.id } }"
        class="flex items-center gap-3 rounded-xl px-2 py-2.5 no-underline transition-colors hover:bg-white/[0.04]"
        data-testid="collection"
      >
        <div class="grid h-14 w-14 shrink-0 grid-cols-2 gap-0.5 overflow-hidden rounded-lg bg-white/[0.04]">
          <CoverThumb
            v-for="book in col.covers"
            :key="book.id"
            :book="book"
            class="rounded-none!"
            :class="col.covers.length === 1 ? 'col-span-2 row-span-2' : ''"
          />
        </div>
        <div class="min-w-0 flex-1">
          <p class="truncate text-[14px] font-semibold text-(--t1)">{{ col.name }}</p>
          <p class="mt-0.5 text-[12px] text-(--t3)">{{ col.books.length }} {{ t('plural.book', col.books.length) }}</p>
        </div>
      </router-link>
    </div>
  </div>
</template>
