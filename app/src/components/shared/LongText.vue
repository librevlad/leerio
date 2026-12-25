<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

/** Text of the listener's: a long one opens and closes */
const props = defineProps<{ text: string }>()
const { t } = useI18n()

const LONG = { chars: 400, lines: 8 }
const isLong = computed(() => props.text.length > LONG.chars || props.text.split('\n').length > LONG.lines)
const open = ref(false)
</script>

<template>
  <div>
    <p class="m-0 break-words whitespace-pre-wrap" :class="{ 'line-clamp-6': isLong && !open }">{{ text }}</p>
    <button
      v-if="isLong"
      type="button"
      class="min-h-11 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-(--accent)"
      :aria-expanded="open"
      @click="open = !open"
    >
      {{ t(open ? 'book.collapse' : 'book.readMore') }}
    </button>
  </div>
</template>
