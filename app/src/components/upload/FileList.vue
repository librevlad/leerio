<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { chapterFileNames, filePath } from '@/utils/audioFiles'
import { formatSize } from '@/utils/format'
import ChapterList from './ChapterList.vue'

/** Files picked for a book that is not saved yet */
const props = defineProps<{ files: File[] }>()
defineEmits<{ move: [from: number, to: number]; remove: [index: number] }>()
const { t } = useI18n()

const items = computed(() => {
  const names = chapterFileNames(props.files.map(filePath))
  return props.files.map((file, i) => ({
    key: `${filePath(file)}:${file.size}`,
    name: names[i]!,
    note: formatSize(file.size, t),
  }))
})
</script>

<template>
  <div>
    <p class="mb-2 text-[11px] font-semibold text-(--t3)">{{ files.length }} {{ t('plural.file', files.length) }}</p>
    <ChapterList
      :items="items"
      removable
      @move="(from, to) => $emit('move', from, to)"
      @remove="(i) => $emit('remove', i)"
    />
  </div>
</template>
