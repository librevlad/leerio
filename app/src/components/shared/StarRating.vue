<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconStar, IconStarOutline } from './icons'

/** A tap on the star that is already set takes the rating away */
defineProps<{ modelValue: number }>()
const emit = defineEmits<{ 'update:modelValue': [val: number] }>()
const { t } = useI18n()

const hovered = ref(0)
</script>

<template>
  <div class="-ml-2.5 flex" @pointerleave="hovered = 0">
    <button
      v-for="star in 5"
      :key="star"
      type="button"
      class="flex h-11 w-11 cursor-pointer items-center justify-center border-0 bg-transparent transition-colors"
      :class="(hovered || modelValue) >= star ? 'text-(--accent)' : 'text-(--t3)'"
      :aria-label="t('book.ratingSet', { rating: star })"
      :aria-pressed="modelValue === star"
      @pointerenter="hovered = $event.pointerType === 'mouse' ? star : 0"
      @click="emit('update:modelValue', star === modelValue ? 0 : star)"
    >
      <component :is="(hovered || modelValue) >= star ? IconStar : IconStarOutline" :size="24" />
    </button>
  </div>
</template>
