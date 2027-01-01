<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Book } from '../../types'
import { useDownloads } from '../../composables/useDownloads'
import { readChapters } from '../../composables/usePlayer'
import { useToast } from '../../composables/useToast'
import { errorText } from '../../utils/errorText'
import ProgressBar from '../shared/ProgressBar.vue'
import { IconCheck, IconDownload, IconTrash, IconX } from '../shared/icons'

const props = defineProps<{ book: Book }>()

const { t } = useI18n()
const toast = useToast()
const dl = useDownloads()
const starting = ref(false)

const downloading = computed(() => dl.isBookDownloading(props.book.id))
const part = computed(() => dl.downloadedPart(props.book.id))
const whole = computed(() => dl.isBookDownloaded(props.book.id))
const percent = computed(() => {
  const p = dl.bookDownloadProgress(props.book.id)
  if (!p) return 0
  const ratio = p.bytesTotal ? p.bytesDownloaded / p.bytesTotal : p.currentTrack / p.totalTracks
  return Math.round(ratio * 100)
})

async function start() {
  if (starting.value) return
  const { book } = props
  starting.value = true
  try {
    const tracks = await readChapters(book.id)
    starting.value = false
    if (!(await dl.downloadBook(book, tracks))) toast.error(t('book.downloadInterrupted'))
  } catch (e) {
    toast.error(errorText(e))
  } finally {
    starting.value = false
  }
}

async function remove() {
  const { id, title } = props.book
  if (!confirm(t('book.removeDownloadConfirm', { title }))) return
  try {
    await dl.deleteBook(id)
  } catch (e) {
    toast.error(errorText(e))
  }
}
</script>

<template>
  <div v-if="downloading" class="flex min-h-11 w-full items-center gap-3 rounded-xl bg-white/[0.03] pl-3">
    <ProgressBar :percent="percent" height="h-1" class="flex-1" />
    <span class="text-[12px] text-(--t2) tabular-nums">{{ percent }}%</span>
    <button
      class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3) hover:text-red-400"
      :aria-label="t('book.cancelDownload')"
      @click="dl.cancelDownload(book.id)"
    >
      <IconX :size="16" />
    </button>
  </div>
  <div v-else-if="part" class="flex min-h-11 w-full items-center gap-2 rounded-xl bg-white/[0.03] pl-3 text-[12px]">
    <span v-if="whole" class="flex items-center gap-2 text-emerald-400">
      <IconCheck :size="14" />
      {{ t('book.downloaded') }}
    </span>
    <template v-else>
      <span class="text-(--t2)">{{ t('book.downloadedPart', { n: part.tracks, total: part.total }) }}</span>
      <button
        class="min-h-11 cursor-pointer border-0 bg-transparent px-2 font-semibold text-(--accent)"
        :disabled="starting"
        @click="start"
      >
        {{ t('book.downloadResume') }}
      </button>
    </template>
    <button
      class="ml-auto flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3) hover:text-red-400"
      :aria-label="t('book.deleteDownload')"
      @click="remove"
    >
      <IconTrash :size="16" />
    </button>
  </div>
  <button
    v-else
    class="btn btn-ghost min-h-11 grow justify-center whitespace-nowrap"
    :disabled="starting"
    @click="start"
  >
    <IconDownload :size="16" />
    {{ t('book.download') }}
  </button>
</template>
