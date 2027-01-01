<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFolderChanges } from '../../composables/useFolderChanges'
import { usePlayer } from '../../composables/usePlayer'

const { t } = useI18n()
const { currentBook, audioError, playbackErrorText, errorPlaces, chapterMissing, tracks, retryAudio, skipErrorTrack } =
  usePlayer()
const { followFolder } = useFolderChanges()

onMounted(() => errorPlaces.value++)
onUnmounted(() => errorPlaces.value--)

const looking = ref(false)

async function retry() {
  const id = currentBook.value?.id
  if (!id || looking.value) return
  if (id.startsWith('fs:')) {
    looking.value = true
    await followFolder(id).finally(() => (looking.value = false))
    if (currentBook.value?.id !== id || !audioError.value) return
  }
  retryAudio()
}
</script>

<template>
  <div
    v-if="audioError"
    role="alert"
    class="flex w-full max-w-[420px] items-center gap-2 rounded-xl bg-red-500/10 py-2 pr-2 pl-4"
  >
    <span class="min-w-0 flex-1 text-[13px] text-red-400">{{ playbackErrorText }}</span>
    <button
      class="min-h-11 rounded-lg border-0 bg-white/10 px-3 text-[12px] font-semibold text-(--t1) transition-colors hover:bg-white/15"
      :disabled="looking"
      @click="retry"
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
