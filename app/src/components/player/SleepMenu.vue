<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayer } from '../../composables/usePlayer'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const { sleepTimer, setSleepTimer, extendSleepTimer } = usePlayer()

const END_OF_TRACK = -1
const MORE_MINUTES = 5

const options = computed(() => [
  ...[5, 15, 30, 45, 60].map((n) => ({ label: t('player.sleepMin', { n }), value: n })),
  { label: t('player.endOfTrack'), value: END_OF_TRACK },
])

function pick(run: () => void) {
  run()
  emit('close')
}
</script>

<template>
  <div
    role="group"
    :aria-label="t('player.sleepTimer')"
    class="grid w-60 grid-cols-2 rounded-xl border border-(--border) bg-(--card-solid) p-1"
  >
    <button
      v-for="option in options"
      :key="option.value"
      class="h-11 cursor-pointer rounded-lg border-0 bg-transparent px-2 text-[13px] whitespace-nowrap transition-colors"
      :class="
        sleepTimer === 0 && option.value === END_OF_TRACK ? 'font-bold text-(--accent)' : 'text-(--t2) hover:bg-white/5'
      "
      @click="pick(() => setSleepTimer(option.value))"
    >
      {{ option.label }}
    </button>
    <template v-if="sleepTimer !== null">
      <button
        v-if="sleepTimer > 0"
        class="h-11 cursor-pointer rounded-lg border-0 bg-transparent px-2 text-[13px] font-bold text-(--accent) transition-colors hover:bg-white/5"
        data-testid="sleep-more"
        @click="pick(() => extendSleepTimer(MORE_MINUTES))"
      >
        {{ t('player.sleepMore', { n: MORE_MINUTES }) }}
      </button>
      <button
        class="h-11 cursor-pointer rounded-lg border-0 bg-transparent px-2 text-[13px] text-(--t2) transition-colors last:odd:col-span-2 hover:bg-white/5"
        @click="pick(() => setSleepTimer(null))"
      >
        {{ t('player.off') }}
      </button>
    </template>
  </div>
</template>
