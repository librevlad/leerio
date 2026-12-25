<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFileScanner } from '../../composables/useFileScanner'
import { useLocalBooks, type LocalBookChanges } from '../../composables/useLocalBooks'
import { moveItem } from '../../utils/audioFiles'
import { trackDisplayName } from '../../utils/format'
import ChapterList from '../upload/ChapterList.vue'
import CoverPicker from '../upload/CoverPicker.vue'

const props = defineProps<{
  open: boolean
  bookId: string
  title: string
  author: string
  busy: boolean
  removable?: boolean
}>()
const emit = defineEmits<{ close: []; remove: []; save: [title: string, author: string, changes: LocalBookChanges] }>()
const { t } = useI18n()
const { getLocalBook } = useLocalBooks()
const { getFsBook } = useFileScanner()

// A book added from files, a book from a folder; a book of the server has neither here
const localBook = computed(() => (props.open ? getLocalBook(props.bookId) : undefined))
const deviceBook = computed(() => localBook.value ?? getFsBook(props.bookId))

const draftTitle = ref('')
const draftAuthor = ref('')
const draftCover = ref('')
/** `order[new] = old` */
const order = ref<number[]>([])
const chapters = computed(() =>
  order.value.flatMap((i) => {
    const track = localBook.value?.tracks[i]
    return track ? [{ key: track.path, name: trackDisplayName(track.filename, i, t) }] : []
  }),
)
const canSave = computed(() => !!draftTitle.value.trim() && !props.busy)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    draftTitle.value = props.title
    draftAuthor.value = props.author
    draftCover.value = deviceBook.value?.coverDataUrl ?? ''
    order.value = localBook.value?.tracks.map((_, i) => i) ?? []
  },
  { immediate: true },
)

function save() {
  if (!canSave.value) return
  const changes: LocalBookChanges = {}
  if (draftCover.value !== (deviceBook.value?.coverDataUrl ?? '')) changes.coverDataUrl = draftCover.value
  if (order.value.some((from, to) => from !== to)) changes.order = order.value
  emit('save', draftTitle.value.trim(), draftAuthor.value.trim(), changes)
}
</script>

<template>
  <Teleport to="body">
    <transition name="dialog">
      <div
        v-if="open"
        class="fixed inset-0 z-[200] flex items-center justify-center p-4"
        @keydown.esc="emit('close')"
        @click.self="emit('close')"
      >
        <div class="pointer-events-none absolute inset-0 bg-black/60 backdrop-blur-sm" />
        <form
          role="dialog"
          aria-modal="true"
          :aria-label="t('book.edit')"
          class="relative max-h-full w-full max-w-sm space-y-4 overflow-y-auto rounded-2xl border border-(--border) p-5"
          style="background: var(--card-solid)"
          @submit.prevent="save"
        >
          <label class="block">
            <span class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('narrate.labelTitle') }}</span>
            <input
              v-model="draftTitle"
              name="title"
              type="text"
              maxlength="300"
              class="input-field w-full px-3.5 py-2.5"
              autofocus
            />
          </label>
          <label class="block">
            <span class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('narrate.labelAuthor') }}</span>
            <input
              v-model="draftAuthor"
              name="author"
              type="text"
              maxlength="300"
              class="input-field w-full px-3.5 py-2.5"
            />
          </label>
          <div v-if="deviceBook">
            <p class="mb-1.5 text-[12px] font-semibold text-(--t2)">{{ t('upload.labelCover') }}</p>
            <CoverPicker v-model="draftCover" />
          </div>
          <div v-if="chapters.length > 1">
            <p class="mb-1.5 text-[12px] font-semibold text-(--t2)">{{ t('book.contents') }}</p>
            <ChapterList :items="chapters" @move="(from, to) => (order = moveItem(order, from, to))" />
          </div>
          <div class="flex gap-2">
            <button type="button" class="btn btn-ghost min-h-11 flex-1 justify-center" @click="emit('close')">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="btn btn-primary min-h-11 flex-1 justify-center" :disabled="!canSave">
              {{ t('common.save') }}
            </button>
          </div>
          <button
            v-if="removable"
            type="button"
            class="min-h-11 w-full cursor-pointer border-0 bg-transparent text-[13px] text-red-400"
            @click="emit('remove')"
          >
            {{ t('book.deleteBook') }}
          </button>
        </form>
      </div>
    </transition>
  </Teleport>
</template>
