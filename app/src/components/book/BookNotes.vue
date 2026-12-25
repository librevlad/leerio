<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'

/** Leaving saves what was typed: a note is never lost to a stray tap */
const props = defineProps<{ note: string; draft?: string }>()
const emit = defineEmits<{ save: [note: string]; close: [] }>()
const { t } = useI18n()

const text = ref(props.draft ?? props.note)
const vFocus = { mounted: (el: HTMLElement) => text.value || el.focus() }

function remove() {
  text.value = ''
  emit('close')
}

onBeforeUnmount(() => {
  const note = text.value.trim()
  if (note !== props.note || props.draft !== undefined) emit('save', note)
})
</script>

<template>
  <div class="px-3">
    <textarea
      v-model="text"
      v-focus
      rows="6"
      maxlength="10000"
      class="input-field w-full resize-none p-3.5 leading-relaxed"
      :aria-label="t('memory.note')"
    />
    <div class="mt-2 flex items-center">
      <button class="btn btn-primary min-h-11" @click="emit('close')">{{ t('common.done') }}</button>
      <button
        v-if="note"
        class="ml-auto min-h-11 cursor-pointer border-0 bg-transparent px-2 text-[13px] text-red-400"
        @click="remove"
      >
        {{ t('common.delete') }}
      </button>
    </div>
  </div>
</template>
