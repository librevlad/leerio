<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { PLAYBACK_SPEEDS, usePlayer } from '../../composables/usePlayer'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const { playbackRate, hasOwnRate, setPlaybackRate, resetPlaybackRate } = usePlayer()

const STEP = 0.05
const SLOWEST = PLAYBACK_SPEEDS[0]
const FASTEST = PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1]!

function step(by: number) {
  const next = Math.round((playbackRate.value + by) / STEP) * STEP
  setPlaybackRate(Number(Math.min(FASTEST, Math.max(SLOWEST, next)).toFixed(2)))
}

function pick(rate: number) {
  setPlaybackRate(rate)
  emit('close')
}
</script>

<template>
  <div
    role="group"
    :aria-label="t('player.speed')"
    class="w-52 rounded-xl border border-(--border) bg-(--card-solid) p-1"
    data-testid="speed-control"
  >
    <div class="flex items-center justify-between">
      <button
        class="h-11 w-14 cursor-pointer rounded-lg border-0 bg-transparent text-[20px] text-(--t1) transition-colors hover:bg-white/5 disabled:opacity-30"
        :aria-label="t('player.slower')"
        :disabled="playbackRate <= SLOWEST"
        @click="step(-STEP)"
      >
        −
      </button>
      <span class="text-[16px] font-bold text-(--t1) tabular-nums" aria-live="polite">{{ playbackRate }}x</span>
      <button
        class="h-11 w-14 cursor-pointer rounded-lg border-0 bg-transparent text-[20px] text-(--t1) transition-colors hover:bg-white/5 disabled:opacity-30"
        :aria-label="t('player.faster')"
        :disabled="playbackRate >= FASTEST"
        @click="step(STEP)"
      >
        +
      </button>
    </div>
    <div class="grid grid-cols-3">
      <button
        v-for="rate in PLAYBACK_SPEEDS"
        :key="rate"
        class="h-11 cursor-pointer rounded-lg border-0 bg-transparent text-[13px] tabular-nums transition-colors"
        :class="playbackRate === rate ? 'font-bold text-(--accent)' : 'text-(--t2) hover:bg-white/5'"
        @click="pick(rate)"
      >
        {{ rate }}x
      </button>
    </div>
    <button
      v-if="hasOwnRate"
      class="h-11 w-full cursor-pointer rounded-lg border-0 bg-transparent text-[13px] text-(--t2) transition-colors hover:bg-white/5"
      data-testid="reset-speed"
      @click="resetPlaybackRate"
    >
      {{ t('library.reset') }}
    </button>
  </div>
</template>
