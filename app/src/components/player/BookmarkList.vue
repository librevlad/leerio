<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Bookmark } from '../../types'
import { IconBookmark, IconEdit } from '../shared/icons'

defineProps<{ bookmarks: Bookmark[]; trackName: (index: number) => string; formatTime: (seconds: number) => string }>()
const emit = defineEmits<{
  open: [bm: Bookmark]
  note: [bm: Bookmark, note: string]
  share: [bm: Bookmark]
  remove: [bm: Bookmark]
}>()
const { t } = useI18n()

const editingId = ref<number | null>(null)
const draft = ref('')

function toggleEdit(bm: Bookmark) {
  if (editingId.value === bm.id) {
    editingId.value = null
    return
  }
  editingId.value = bm.id
  draft.value = bm.note
}

function save(bm: Bookmark) {
  const note = draft.value.trim()
  if (note !== bm.note) emit('note', bm, note)
  editingId.value = null
}
</script>

<template>
  <ul class="m-0 list-none p-0">
    <li
      v-for="bm in bookmarks"
      :key="bm.id"
      class="rounded-lg"
      :class="editingId === bm.id ? 'bg-white/[0.04]' : ''"
      data-testid="bookmark"
    >
      <div class="flex items-center">
        <button
          class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left"
          @click="emit('open', bm)"
        >
          <IconBookmark :size="14" class="shrink-0 text-(--accent)" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[13px] text-(--t1)">{{ bm.note || trackName(bm.track) }}</span>
            <span v-if="bm.note" class="block truncate text-[11px] text-(--t3)">{{ trackName(bm.track) }}</span>
          </span>
          <span class="shrink-0 text-[12px] text-(--t3) tabular-nums">{{ formatTime(bm.time) }}</span>
        </button>
        <button
          class="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3)"
          :aria-label="t('player.editBookmark')"
          :aria-expanded="editingId === bm.id"
          @click="toggleEdit(bm)"
        >
          <IconEdit :size="16" />
        </button>
      </div>
      <form
        v-if="editingId === bm.id"
        class="px-3 pb-3"
        @submit.prevent="save(bm)"
        @keydown.esc.stop="editingId = null"
      >
        <input
          v-model="draft"
          type="text"
          maxlength="500"
          class="input-field w-full px-3.5 py-2.5"
          :placeholder="t('player.bookmarkNote')"
          :aria-label="t('player.bookmarkNote')"
        />
        <div class="mt-2 flex items-center gap-2">
          <button type="submit" class="btn btn-primary min-h-11">{{ t('player.save') }}</button>
          <button
            type="button"
            class="min-h-11 cursor-pointer border-0 bg-transparent px-3 text-[13px] text-(--t2)"
            @click="emit('share', bm)"
          >
            {{ t('book.share') }}
          </button>
          <button
            type="button"
            class="ml-auto min-h-11 cursor-pointer border-0 bg-transparent px-2 text-[13px] text-red-400"
            @click="emit('remove', bm)"
          >
            {{ t('common.delete') }}
          </button>
        </div>
      </form>
    </li>
  </ul>
</template>
