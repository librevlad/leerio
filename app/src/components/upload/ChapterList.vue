<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconCheck, IconChevronDown, IconChevronUp, IconEdit, IconTrash, IconX } from '@/components/shared/icons'

/**
 * Chapters in the order they play. `removable`: before the book is saved a file can still be left out.
 * `editable`: chapters of a saved book, each opens for a new name and removal. `fixed`: files of the device's
 * own folder, whose number and order the app does not change.
 */
defineProps<{
  items: { key: string; name: string; note?: string }[]
  removable?: boolean
  editable?: boolean
  fixed?: boolean
}>()
defineEmits<{ move: [from: number, to: number]; remove: [index: number]; rename: [index: number, name: string] }>()
const { t } = useI18n()

const editing = ref('')
const text = ref('')
const vFocus = { mounted: (el: HTMLElement) => el.focus({ preventScroll: true }) }

const button =
  'flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-25'
</script>

<template>
  <ol class="space-y-1.5">
    <li
      v-for="(item, i) in items"
      :key="item.key"
      class="flex items-center rounded-xl bg-white/[0.03] py-0.5 pr-0.5 pl-3"
      data-testid="chapter"
    >
      <span class="mr-2.5 shrink-0 text-[12px] text-(--t3)">{{ i + 1 }}</span>
      <template v-if="editing === item.key">
        <input
          v-model="text"
          v-focus
          type="text"
          maxlength="200"
          class="input-field min-h-11 min-w-0 flex-1 px-3"
          :aria-label="t('book.chapterName')"
          @input="$emit('rename', i, text)"
          @keydown.enter.prevent="editing = ''"
          @keydown.esc.stop="editing = ''"
        />
        <button
          v-if="!fixed && items.length > 1"
          type="button"
          :class="button"
          class="text-red-400!"
          :aria-label="t('book.deleteChapter', { name: item.name })"
          @click="$emit('remove', i)"
        >
          <IconTrash :size="16" />
        </button>
        <button type="button" :class="button" :aria-label="t('common.done')" @click="editing = ''">
          <IconCheck :size="18" />
        </button>
      </template>
      <span v-else class="line-clamp-2 min-w-0 flex-1 text-[13px] break-words text-(--t2)">{{ item.name }}</span>
      <span v-if="item.note" class="ml-2 shrink-0 text-[11px] text-(--t3)">{{ item.note }}</span>
      <template v-if="items.length > 1 && !fixed && editing !== item.key">
        <button
          type="button"
          :class="button"
          :disabled="i === 0"
          :aria-label="t('upload.moveUp', { name: item.name })"
          @click="$emit('move', i, i - 1)"
        >
          <IconChevronUp :size="18" />
        </button>
        <button
          type="button"
          :class="button"
          :disabled="i === items.length - 1"
          :aria-label="t('upload.moveDown', { name: item.name })"
          @click="$emit('move', i, i + 1)"
        >
          <IconChevronDown :size="18" />
        </button>
      </template>
      <button
        v-if="removable"
        type="button"
        :class="button"
        :aria-label="t('upload.deleteFileAria', { name: item.name })"
        @click="$emit('remove', i)"
      >
        <IconX :size="16" />
      </button>
      <button
        v-if="editable && editing !== item.key"
        type="button"
        :class="button"
        :aria-label="`${t('book.edit')}: ${item.name}`"
        @click="((editing = item.key), (text = item.name))"
      >
        <IconEdit :size="16" />
      </button>
    </li>
  </ol>
</template>
