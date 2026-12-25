<script setup lang="ts" generic="K extends string">
/** One of several, in a row that scrolls */
defineProps<{ options: { key: K; label: string; hint?: string }[] }>()
const chosen = defineModel<K>({ required: true })
</script>

<template>
  <div class="scrollbar-hide flex gap-2 overflow-x-auto">
    <button
      v-for="option in options"
      :key="option.key"
      class="min-h-11 shrink-0 cursor-pointer rounded-full border px-4 text-[12px] font-medium transition-colors"
      :class="
        chosen === option.key
          ? 'border-(--accent)/20 bg-(--accent-soft) text-(--accent)'
          : 'border-white/[0.08] bg-transparent text-(--t2) hover:bg-white/5'
      "
      :title="option.hint"
      :aria-pressed="chosen === option.key"
      @click="chosen = option.key"
    >
      {{ option.label }}
    </button>
  </div>
</template>
