<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Book } from '../../types'
import { bookCover } from '../../utils/bookCover'
import { titleInitial } from '../../utils/format'

/** A cover, or the first letter of the title. The size comes from the outside. */
const props = defineProps<{ book: Book }>()
const src = computed(() => bookCover(props.book))
const failed = ref(false)
watch(src, () => (failed.value = false))
</script>

<template>
  <div class="overflow-hidden rounded-lg bg-(--accent-soft)">
    <img
      v-if="src && !failed"
      :src="src"
      class="h-full w-full object-cover"
      alt=""
      loading="lazy"
      @error="failed = true"
    />
    <div v-else class="flex h-full w-full items-center justify-center text-[20px] font-bold text-(--accent)">
      {{ titleInitial(book.title) }}
    </div>
  </div>
</template>
