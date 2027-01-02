<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBackLayer } from '../../composables/useBackLayers'
import { useTapOutside } from '../../composables/useTapOutside'
import type { Bookmark } from '../../types'
import { withEdited } from '../../utils/edited'
import { IconBookmark, IconEdit } from '../shared/icons'

const props = defineProps<{
  bookmarks: Bookmark[]
  chapterOf: (bm: Bookmark) => string
  isHere: (bm: Bookmark) => boolean
  formatTime: (seconds: number) => string
}>()
const emit = defineEmits<{
  open: [bm: Bookmark]
  note: [bm: Bookmark, note: string]
  share: [bm: Bookmark]
  remove: [bm: Bookmark]
}>()
const { t } = useI18n()

function chapterName(bm: Bookmark) {
  const name = props.chapterOf(bm)
  return props.isHere(bm) ? name : t('player.chapterMissing', { name })
}

/** As it was when the listener began to change it */
const editing = ref<Bookmark | null>(null)
const draft = ref('')
const changed = () => !!editing.value && draft.value.trim() !== editing.value.note

const form = ref<HTMLElement[]>([])
/** False: there is a text that would be lost */
function leave() {
  if (changed() && !confirm(t('common.discardConfirm'))) return false
  editing.value = null
  return true
}
useBackLayer(() => !!editing.value, leave)
useTapOutside(
  computed(() => (changed() ? form.value[0] : undefined)),
  leave,
)

function toggleEdit(bm: Bookmark) {
  const open = editing.value?.id === bm.id
  if (!leave() || open) return
  editing.value = { ...bm }
  draft.value = bm.note
}

function remove(bm: Bookmark) {
  emit('remove', bm)
  editing.value = null
}

function save() {
  if (changed()) emit('note', editing.value!, draft.value.trim())
  editing.value = null
}
</script>

<template>
  <ul class="m-0 list-none p-0">
    <li
      v-for="bm in withEdited(bookmarks, editing)"
      :key="bm.id"
      class="rounded-lg"
      :class="editing?.id === bm.id ? 'bg-white/[0.04]' : ''"
      data-testid="bookmark"
    >
      <div class="flex items-center">
        <button
          class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left disabled:cursor-default disabled:opacity-50"
          :disabled="!isHere(bm)"
          @click="emit('open', bm)"
        >
          <IconBookmark :size="14" class="shrink-0 text-(--accent)" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[13px] text-(--t1)">{{ bm.note || chapterName(bm) }}</span>
            <span v-if="bm.note" class="block truncate text-[11px] text-(--t3)">{{ chapterName(bm) }}</span>
          </span>
          <span class="shrink-0 text-[12px] text-(--t3) tabular-nums">{{ formatTime(bm.time) }}</span>
        </button>
        <button
          class="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3)"
          :aria-label="t('player.editBookmark')"
          :aria-expanded="editing?.id === bm.id"
          @click="toggleEdit(bm)"
        >
          <IconEdit :size="16" />
        </button>
      </div>
      <form v-if="editing?.id === bm.id" ref="form" class="px-3 pb-3" @submit.prevent="save" @keydown.esc.stop="leave">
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
            @click="remove(bm)"
          >
            {{ t('common.delete') }}
          </button>
        </div>
      </form>
    </li>
  </ul>
</template>
