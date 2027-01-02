<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { usePlayer } from '../composables/usePlayer'
import { trackDisplayName } from '../utils/format'
import {
  IconPlay,
  IconPause,
  IconX,
  IconBookmark,
  IconBookmarkFilled,
  IconSkipBack,
  IconSkipForward,
} from '../components/shared/icons'
import PlaybackError from '../components/player/PlaybackError.vue'
import AppToast from '../components/layout/AppToast.vue'
import { useBookmarkHere } from '../composables/useBookmarkHere'

const router = useRouter()
const { t } = useI18n()

const {
  currentBook,
  currentTrack,
  currentTrackIndex,
  currentTime,
  duration,
  bookFinished,
  formatTime,
  isPlaying,
  isLoading,
  chapterMissing,
  shownTime,
  togglePlay,
  prevTrack,
  nextTrack,
  skipForward,
  skipBackward,
} = usePlayer()
const { justMarked, addHere } = useBookmarkHere()

const chapterName = computed(() => {
  if (!currentTrack.value) return ''
  return trackDisplayName(currentTrack.value.filename, currentTrackIndex.value, t)
})

function exit() {
  router.back()
}
</script>

<template>
  <div
    class="safe-x fixed inset-0 z-[200] flex flex-col select-none"
    style="background: #0b0b0f; color: #fff; -webkit-user-select: none; user-select: none"
  >
    <!-- Top: Book title + chapter + exit button -->
    <div class="flex items-start justify-between px-6 pt-[calc(1.5rem+var(--safe-top))] pb-2">
      <div class="min-w-0 flex-1 pr-4">
        <p class="truncate text-[20px] font-bold text-white/90">
          {{ currentBook?.title ?? '' }}
        </p>
        <p class="mt-1 truncate text-[16px] text-white/50">
          {{ chapterName }}
        </p>
      </div>
      <button
        class="mr-3 flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-0 bg-white/[0.08]"
        :class="justMarked ? 'text-(--accent)' : ''"
        :aria-label="t('player.addBookmark')"
        :disabled="!currentBook || isLoading || !!chapterMissing"
        @click="addHere"
      >
        <component :is="justMarked ? IconBookmarkFilled : IconBookmark" :size="22" />
      </button>
      <button
        class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-0 transition-colors"
        style="background: rgba(255, 255, 255, 0.08)"
        :aria-label="t('player.carModeExit')"
        @click="exit"
      >
        <IconX :size="20" style="color: rgba(255, 255, 255, 0.6)" />
      </button>
    </div>

    <PlaybackError class="mx-auto px-6" />

    <!-- Center: Huge playback controls -->
    <div
      class="grid flex-1 grid-cols-[repeat(3,auto)] place-content-center place-items-center gap-x-4 gap-y-8 px-6 sm:gap-x-10 landscape:grid-cols-[repeat(5,auto)] landscape:gap-x-3"
    >
      <button
        class="col-start-1 row-start-2 flex h-20 w-20 items-center justify-center rounded-full border-0 text-white/70 transition-all active:scale-95 disabled:opacity-30 sm:h-24 sm:w-24 landscape:row-start-1"
        style="background: rgba(255, 255, 255, 0.06)"
        :aria-label="t('player.prevTrack')"
        :disabled="!!chapterMissing"
        @click="prevTrack"
      >
        <IconSkipBack :size="36" />
      </button>

      <!-- Skip backward -30s -->
      <button
        class="col-start-1 row-start-1 flex h-20 w-20 items-center justify-center rounded-full border-0 transition-all active:scale-95 disabled:opacity-30 sm:h-24 sm:w-24 landscape:col-start-2"
        style="background: rgba(255, 255, 255, 0.06)"
        :aria-label="t('player.carModeBack30')"
        :disabled="!!chapterMissing"
        @click="skipBackward(30)"
      >
        <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor" style="color: rgba(255, 255, 255, 0.7)">
          <path
            d="M12.5 3C17.15 3 21.08 6.03 22.47 10.22L20.1 11C19.05 7.81 16.04 5.5 12.5 5.5C10.54 5.5 8.77 6.22 7.38 7.38L10 10H3V3L5.6 5.6C7.45 4 9.85 3 12.5 3M11 20C11 21.11 10.1 22 9 22H5V20H9V18H7V16H9V14H5V12H9A2 2 0 0 1 11 14V15.5A1.5 1.5 0 0 1 9.5 17A1.5 1.5 0 0 1 11 18.5V20M19 14V20C19 21.11 18.11 22 17 22H15A2 2 0 0 1 13 20V14A2 2 0 0 1 15 12H17C18.11 12 19 12.9 19 14M15 14V20H17V14H15Z"
          />
        </svg>
      </button>

      <!-- Play / Pause -->
      <button
        class="col-start-2 row-start-1 flex h-[120px] w-[120px] items-center justify-center rounded-full border-0 transition-all active:scale-95 sm:h-[140px] sm:w-[140px] landscape:col-start-3"
        style="background: var(--gradient-accent); box-shadow: 0 8px 40px var(--accent-glow)"
        :aria-label="isPlaying ? t('player.pause') : bookFinished ? t('player.startOver') : t('player.play')"
        :disabled="isLoading || !currentBook"
        @click="togglePlay"
      >
        <div
          v-if="isLoading || !currentBook"
          class="h-10 w-10 animate-spin rounded-full border-[3px] border-white/30 border-t-white"
        />
        <component :is="isPlaying ? IconPause : IconPlay" v-else :size="48" style="color: #fff" />
      </button>

      <!-- Skip forward +30s -->
      <button
        class="col-start-3 row-start-1 flex h-20 w-20 items-center justify-center rounded-full border-0 transition-all active:scale-95 disabled:opacity-30 sm:h-24 sm:w-24 landscape:col-start-4"
        style="background: rgba(255, 255, 255, 0.06)"
        :aria-label="t('player.carModeForward30')"
        :disabled="!!chapterMissing"
        @click="skipForward(30)"
      >
        <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor" style="color: rgba(255, 255, 255, 0.7)">
          <path
            d="M11.5 3C6.85 3 2.92 6.03 1.53 10.22L3.9 11C4.95 7.81 7.96 5.5 11.5 5.5C13.46 5.5 15.23 6.22 16.62 7.38L14 10H21V3L18.4 5.6C16.55 4 14.15 3 11.5 3M19 14V20C19 21.11 18.11 22 17 22H15A2 2 0 0 1 13 20V14A2 2 0 0 1 15 12H17C18.11 12 19 12.9 19 14M15 14V20H17V14H15M11 20C11 21.11 10.1 22 9 22H5V20H9V18H7V16H9V14H5V12H9A2 2 0 0 1 11 14V15.5A1.5 1.5 0 0 1 9.5 17A1.5 1.5 0 0 1 11 18.5V20Z"
          />
        </svg>
      </button>

      <button
        class="col-start-3 row-start-2 flex h-20 w-20 items-center justify-center rounded-full border-0 text-white/70 transition-all active:scale-95 disabled:opacity-30 sm:h-24 sm:w-24 landscape:col-start-5 landscape:row-start-1"
        style="background: rgba(255, 255, 255, 0.06)"
        :aria-label="t('player.nextTrack')"
        :disabled="!!chapterMissing"
        @click="nextTrack"
      >
        <IconSkipForward :size="36" />
      </button>
    </div>

    <!-- Bottom: Simple progress bar -->
    <div class="px-6 pt-2 pb-[calc(2rem+var(--safe-bottom))]">
      <div class="h-[6px] w-full rounded-full" style="background: rgba(255, 255, 255, 0.08)">
        <div
          class="h-full rounded-full transition-all duration-500"
          style="background: linear-gradient(90deg, #ff8a00, #ffaa40)"
          :style="{ width: shownTime.percent + '%' }"
        />
      </div>
      <div class="mt-2 flex justify-between text-[13px] text-white/60 tabular-nums">
        <span>{{ formatTime(currentTime) }}</span>
        <span>{{ formatTime(duration) }}</span>
      </div>
    </div>
    <AppToast top />
  </div>
</template>
