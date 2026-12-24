<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDownloads } from '../../composables/useDownloads'
import { usePlayer } from '../../composables/usePlayer'
import { useToast } from '../../composables/useToast'
import { trackDisplayName } from '../../utils/format'
import { IconSkipBack } from '../shared/icons'

const { t } = useI18n()
const toast = useToast()
const downloads = useDownloads()
const { currentBook, tracks, currentTrackIndex, currentTime, duration, playTrack, formatTime } = usePlayer()

const trackPercent = computed(() => (duration.value ? Math.min(100, (currentTime.value / duration.value) * 100) : 0))

const isDownloaded = (index: number) =>
  !!currentBook.value && downloads.isNative.value && downloads.isTrackDownloaded(currentBook.value.id, index)

function startOver() {
  const from = { book: currentBook.value?.id, track: currentTrackIndex.value, time: currentTime.value }
  void playTrack(0)
  toast.success(t('player.startedOver'), {
    label: t('common.undo'),
    run: () => {
      if (currentBook.value?.id === from.book) void playTrack(from.track, from.time)
    },
  })
}
</script>

<template>
  <div class="scrollbar-hide overflow-y-auto">
    <button
      v-if="currentTrackIndex > 0 || currentTime > 5"
      class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-3 text-left text-[13px] text-(--t2) transition-colors hover:bg-white/[0.03]"
      data-testid="start-over"
      @click="startOver"
    >
      <span class="flex w-6 shrink-0 justify-end"><IconSkipBack :size="14" /></span>
      {{ t('player.startOver') }}
    </button>
    <button
      v-for="(track, i) in tracks"
      :key="i"
      class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg border-0 px-3 text-left transition-colors hover:bg-white/[0.03]"
      :class="i === currentTrackIndex ? 'bg-(--accent-soft)' : 'bg-transparent'"
      :aria-current="i === currentTrackIndex || undefined"
      @click="playTrack(i)"
    >
      <span
        class="w-6 shrink-0 text-right text-[11px]"
        :class="i === currentTrackIndex ? 'font-semibold text-(--accent)' : 'text-(--t3)'"
      >
        {{ i + 1 }}
      </span>
      <span class="min-w-0 flex-1">
        <span
          class="block truncate text-[13px]"
          :class="i === currentTrackIndex ? 'font-semibold text-(--t1)' : 'text-(--t2)'"
        >
          {{ trackDisplayName(track.filename, i, t) }}
        </span>
        <span v-if="i === currentTrackIndex" class="mt-1 block h-[2px] rounded-full bg-(--accent)/15">
          <span class="block h-full rounded-full bg-(--accent)" :style="{ width: trackPercent + '%' }" />
        </span>
      </span>
      <span
        v-if="isDownloaded(i)"
        class="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
        :title="t('player.downloaded')"
      />
      <span v-if="track.duration" class="shrink-0 text-[11px] text-(--t2) tabular-nums">
        {{ formatTime(track.duration) }}
      </span>
    </button>
  </div>
</template>
