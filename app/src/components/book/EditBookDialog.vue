<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBackLayer } from '../../composables/useBackLayers'
import { useFileScanner } from '../../composables/useFileScanner'
import { useLocalBooks, type ChapterDraft, type LocalBookChanges } from '../../composables/useLocalBooks'
import { readChapters } from '../../composables/usePlayer'
import {
  AUDIO_ACCEPT,
  compareFileNames,
  isAudioFile,
  isUploadable,
  moveItem,
  renamedChapter,
} from '../../utils/audioFiles'
import { isUploadedBook } from '../../utils/bookNumbers'
import { trackDisplayName } from '../../utils/format'
import { useOpenSheet } from '../../utils/floating'
import ChapterList from '../upload/ChapterList.vue'
import { IconPlus } from '../shared/icons'
import CoverPicker from '../upload/CoverPicker.vue'
import type { Track } from '../../types'

const props = defineProps<{
  open: boolean
  bookId: string
  title: string
  author: string
  /** Of a book of the server */
  reader?: string
  /** The one that is shown */
  cover: string
  busy: boolean
}>()
const emit = defineEmits<{ close: []; remove: []; save: [title: string, author: string, changes: LocalBookChanges] }>()
const { t } = useI18n()
const { getLocalBook } = useLocalBooks()
const { getFsBook } = useFileScanner()

const isUploaded = computed(() => isUploadedBook(props.bookId))
const localBook = computed(() => (props.open ? getLocalBook(props.bookId) : undefined))
const deviceBook = computed(() => localBook.value ?? getFsBook(props.bookId))
/** Chapters of a book of the server, once they have come */
const uploadedTracks = shallowRef<Track[]>()
const tracks = computed(() => deviceBook.value?.tracks ?? uploadedTracks.value)
/** As it was when the dialog was opened */
const savedCover = ref('')

const draftTitle = ref('')
const draftAuthor = ref('')
const draftReader = ref('')
const draftCover = ref('')
type Draft = ChapterDraft & { key: string }
const draftChapters = shallowRef<Draft[]>([])

const chapterName = (chapter: ChapterDraft, i: number) => trackDisplayName(chapter.filename, i, t)
const saved = computed<Draft[]>(
  () => tracks.value?.map(({ path, filename }, from) => ({ key: path, from, filename, path })) ?? [],
)
const chapters = computed(() =>
  draftChapters.value.map((chapter, i) => ({ key: chapter.key, name: chapterName(chapter, chapter.from ?? i) })),
)
const coverChanged = computed(() => draftCover.value !== savedCover.value)
const chaptersChanged = computed(
  () =>
    draftChapters.value.length !== saved.value.length ||
    draftChapters.value.some(({ from, filename }, i) => from !== i || filename !== saved.value[i]!.filename),
)
const changed = computed(
  () =>
    draftTitle.value.trim() !== props.title.trim() ||
    draftAuthor.value.trim() !== props.author.trim() ||
    draftReader.value.trim() !== (props.reader ?? '') ||
    coverChanged.value ||
    chaptersChanged.value,
)
const canSave = computed(() => !!draftTitle.value.trim() && !props.busy)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    draftTitle.value = props.title
    draftAuthor.value = props.author
    draftReader.value = props.reader ?? ''
    savedCover.value = isUploaded.value ? props.cover : (deviceBook.value?.coverDataUrl ?? '')
    draftCover.value = savedCover.value
    uploadedTracks.value = undefined
    draftChapters.value = [...saved.value]
    if (isUploaded.value) void loadChapters(props.bookId)
  },
  { immediate: true },
)

let loadOp = 0
const loading = ref(false)
/** Out of reach, they stay as they are: the rest can be changed without them */
async function loadChapters(id: string) {
  const op = ++loadOp
  loading.value = true
  const loaded = await readChapters(id).catch(() => undefined)
  if (op !== loadOp) return
  loading.value = false
  if (id !== props.bookId) return
  uploadedTracks.value = loaded
  draftChapters.value = [...saved.value]
}

function leave() {
  if (!props.busy && (!changed.value || confirm(t('common.discardConfirm')))) emit('close')
}
useBackLayer(() => props.open, leave)
useOpenSheet(() => props.open)

/** An empty name is the one the chapter had */
function renameChapter(i: number, name: string) {
  const chapter = draftChapters.value[i]!
  const before = chapter.from === undefined ? chapter.file!.name : saved.value[chapter.from]!.filename
  const filename = name.trim() ? renamedChapter(before, name.trim()) : before
  const same = name.trim() === trackDisplayName(before, chapter.from ?? i, t)
  draftChapters.value = draftChapters.value.map((other, at) =>
    at === i ? { ...chapter, filename: same ? before : filename } : other,
  )
}

function removeChapter(i: number) {
  const { from } = draftChapters.value[i]!
  const { name } = chapters.value[i]!
  if (from !== undefined && !confirm(t('book.confirmDeleteChapter', { name }))) return
  draftChapters.value = draftChapters.value.filter((_, at) => at !== i)
}

function addChapters(e: Event) {
  const input = e.target as HTMLInputElement
  const isTaken = (file: File) => isAudioFile(file) && (!isUploaded.value || isUploadable(file))
  const files = [...(input.files ?? [])].filter(isTaken).sort((a, b) => compareFileNames(a.name, b.name))
  input.value = ''
  const added = files.map((file) => ({ key: crypto.randomUUID(), file, filename: file.name }))
  draftChapters.value = [...draftChapters.value, ...added]
}

function save() {
  if (!canSave.value) return
  const changes: LocalBookChanges = {}
  if (props.reader !== undefined) changes.reader = draftReader.value.trim()
  if (coverChanged.value) changes.coverDataUrl = draftCover.value
  if (chaptersChanged.value) {
    changes.chapters = draftChapters.value
    const kept = new Set(draftChapters.value.map(({ key }) => key))
    changes.removed = saved.value.map(({ key }) => key).filter((key) => !kept.has(key))
  }
  emit('save', draftTitle.value.trim(), draftAuthor.value.trim(), changes)
}
</script>

<template>
  <Teleport to="body">
    <transition name="dialog">
      <div
        v-if="open"
        class="fixed inset-0 z-[200] flex items-center justify-center p-4"
        @keydown.esc="leave"
        @click.self="leave"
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
          <label v-if="reader !== undefined" class="block">
            <span class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('upload.labelReader') }}</span>
            <input
              v-model="draftReader"
              name="reader"
              type="text"
              maxlength="300"
              class="input-field w-full px-3.5 py-2.5"
            />
          </label>
          <div v-if="deviceBook || isUploaded">
            <p class="mb-1.5 text-[12px] font-semibold text-(--t2)">{{ t('upload.labelCover') }}</p>
            <CoverPicker v-model="draftCover" />
          </div>
          <div v-if="tracks">
            <p class="mb-1.5 text-[12px] font-semibold text-(--t2)">{{ t('book.contents') }}</p>
            <ChapterList
              :items="chapters"
              editable
              :fixed="!localBook && !isUploaded"
              @move="(from, to) => (draftChapters = moveItem(draftChapters, from, to))"
              @rename="renameChapter"
              @remove="removeChapter"
            />
            <label v-if="localBook || isUploaded" class="btn btn-ghost mt-2 min-h-11">
              <IconPlus :size="16" />
              {{ t('book.addChapters') }}
              <input type="file" name="chapters" :accept="AUDIO_ACCEPT" multiple class="hidden" @change="addChapters" />
            </label>
          </div>
          <div v-else-if="isUploaded && loading" class="skeleton h-11 rounded-xl" />
          <div class="flex gap-2">
            <button type="button" class="btn btn-ghost min-h-11 flex-1 justify-center" @click="emit('close')">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="btn btn-primary min-h-11 flex-1 justify-center" :disabled="!canSave">
              {{ t('common.save') }}
            </button>
          </div>
          <button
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
