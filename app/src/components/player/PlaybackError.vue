<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { usePlayer } from '../../composables/usePlayer'

const { t } = useI18n()
const { audioError, playbackErrorKey, chapterMissing, tracks, retryAudio, skipErrorTrack } = usePlayer()
</script>

<template>
  <div v-if="audioError" class="flex w-full max-w-[420px] items-center gap-2 rounded-xl bg-red-500/10 py-2 pr-2 pl-4">
    <span class="min-w-0 flex-1 text-[13px] text-red-400">{{ t(playbackErrorKey, { n: chapterMissing }) }}</span>
    <button
      class="min-h-11 rounded-lg border-0 bg-white/10 px-3 text-[12px] font-semibold text-(--t1) transition-colors hover:bg-white/15"
      @click="retryAudio"
    >
      {{ t('player.retry') }}
    </button>
    <button
      v-if="tracks.length > 1 || chapterMissing"
      class="min-h-11 rounded-lg border-0 bg-white/10 px-3 text-[12px] font-semibold text-(--t1) transition-colors hover:bg-white/15"
      @click="skipErrorTrack"
    >
      {{ t(chapterMissing ? 'player.startOver' : 'player.skipChapter') }}
    </button>
  </div>
</template>
