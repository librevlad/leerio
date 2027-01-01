<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useBackLayer } from '../composables/useBackLayers'
import { useKnownBooks } from '../composables/useKnownBooks'
import { useRecords } from '../composables/useRecords'
import { useToast } from '../composables/useToast'
import type { Collection } from '../types'
import { moveItem } from '../utils/audioFiles'
import BottomSheet from '../components/layout/BottomSheet.vue'
import CheckList from '../components/shared/CheckList.vue'
import CoverThumb from '../components/shared/CoverThumb.vue'
import EmptyState from '../components/shared/EmptyState.vue'
import ChapterList from '../components/upload/ChapterList.vue'
import EntryEditor from '../components/shared/EntryEditor.vue'
import { IconArrowLeft, IconEdit, IconLibrary, IconList, IconPlus, IconX } from '../components/shared/icons'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const toast = useToast()
const records = useRecords()
const { books, loadSeen, loadCatalog } = useKnownBooks()

const collection = ref<Collection | null>(null)
const editing = ref(false)
const picking = ref(false)
useBackLayer(
  () => picking.value,
  () => (picking.value = false),
)

async function load() {
  const found = (await records.getCollections()).find((c) => String(c.id) === route.params.id)
  if (!found) return router.replace({ name: 'collections' })
  collection.value = found
}
watch([() => route.params.id, records.version], () => route.name === 'collection' && load(), { immediate: true })
void loadSeen().catch(() => {})
void loadCatalog()

const rows = computed(() => collection.value?.books.map((id) => ({ id, book: books.value.get(id) })) ?? [])
const choice = computed(() =>
  [...books.value.values()]
    .map((book) => ({
      key: book.id,
      label: book.title,
      note: book.author,
      checked: !!collection.value?.books.includes(book.id),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
)

async function change(action: () => Promise<unknown>) {
  try {
    await action()
    return true
  } catch {
    toast.error(t('book.recordError'))
    return false
  }
}

function setBooks(next: string[]) {
  const col = collection.value!
  return change(() => records.editCollection(col, { books: next }))
}

const ordering = ref(false)
useBackLayer(
  () => ordering.value,
  () => (ordering.value = false),
)
const orderItems = computed(() =>
  rows.value.map(({ id, book }) => ({ key: id, name: book?.title ?? t('book.unknownBook') })),
)

function toggle(bookId: string) {
  const now = collection.value!.books
  return setBooks(now.includes(bookId) ? now.filter((id) => id !== bookId) : [...now, bookId])
}

async function takeOut(bookId: string) {
  const before = collection.value!.books
  if (!(await setBooks(before.filter((id) => id !== bookId)))) return
  toast.success(t('collections.bookRemoved'), { label: t('common.undo'), run: () => void setBooks(before) })
}

function rename(name: string) {
  const col = collection.value!
  return change(async () => {
    await records.editCollection(col, { name })
    editing.value = false
  })
}

async function remove() {
  const col = collection.value!
  if (!(await change(() => records.removeCollection(col)))) return
  const undo = () => void change(() => records.addCollection(col.name, col.books))
  toast.success(t('collections.deleted'), { label: t('common.undo'), run: undo })
}
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <router-link
      :to="{ name: 'collections' }"
      class="-ml-3 inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-[13px] font-medium text-(--t3) no-underline hover:bg-white/5 hover:text-(--t1)"
    >
      <IconArrowLeft :size="15" />
      {{ t('collections.title') }}
    </router-link>

    <template v-if="collection">
      <EntryEditor
        v-if="editing"
        class="mt-2"
        line
        :text="collection.name"
        :label="t('collections.name')"
        @save="rename"
        @cancel="editing = false"
        @remove="remove"
      />
      <div v-else class="mt-2 flex items-center gap-2">
        <h1 class="page-title min-w-0 flex-1 break-words">{{ collection.name }}</h1>
        <button
          class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t3) hover:bg-white/10 hover:text-(--t1)"
          :aria-label="t('book.edit')"
          @click="editing = true"
        >
          <IconEdit :size="18" />
        </button>
        <button
          v-if="rows.length > 1"
          class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t3) hover:bg-white/10 hover:text-(--t1)"
          :aria-label="t('collections.order')"
          @click="ordering = true"
        >
          <IconList :size="18" />
        </button>
        <button class="btn btn-primary min-h-11 shrink-0" @click="picking = true">
          <IconPlus :size="16" />
          {{ t('collections.books') }}
        </button>
      </div>

      <EmptyState v-if="!rows.length" :icon="IconLibrary" :title="t('collections.noBooks')" />
      <div v-else class="mt-4 space-y-0.5">
        <div
          v-for="{ id, book } in rows"
          :key="id"
          class="flex items-center rounded-xl pr-1 transition-colors hover:bg-white/[0.04]"
          data-testid="collection-book"
        >
          <router-link
            v-if="book"
            :to="{ name: 'book', params: { id } }"
            class="flex min-w-0 flex-1 items-center gap-3 px-2 py-2.5 no-underline"
          >
            <CoverThumb :book="book" class="h-14 w-14 shrink-0" />
            <div class="min-w-0 flex-1">
              <p class="line-clamp-2 text-[14px] leading-snug font-semibold text-(--t1)">{{ book.title }}</p>
              <p v-if="book.author" class="mt-0.5 truncate text-[12px] text-(--t2)">{{ book.author }}</p>
            </div>
          </router-link>
          <p v-else class="flex min-h-19 flex-1 items-center px-2 text-[14px] text-(--t3)">
            {{ t('book.unknownBook') }}
          </p>
          <button
            class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t3) hover:bg-white/10 hover:text-(--t1)"
            :aria-label="t('collections.takeOut')"
            @click="takeOut(id)"
          >
            <IconX :size="16" />
          </button>
        </div>
      </div>
    </template>

    <BottomSheet :open="ordering" :label="t('collections.order')" @close="ordering = false">
      <h2 class="m-0 px-3 pb-3 text-[16px] font-bold text-(--t1)">{{ t('collections.order') }}</h2>
      <ChapterList
        class="m-0 list-none px-3"
        :items="orderItems"
        @move="(from, to) => setBooks(moveItem(collection!.books, from, to))"
      />
    </BottomSheet>

    <BottomSheet :open="picking" :label="t('collections.books')" @close="picking = false">
      <CheckList :items="choice" :placeholder="t('library.search')" @toggle="toggle" />
      <div class="px-3 pt-3">
        <button class="btn btn-primary min-h-11 w-full justify-center" @click="picking = false">
          {{ t('common.done') }}
        </button>
      </div>
    </BottomSheet>
  </div>
</template>
