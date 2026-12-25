<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Quote } from '../../types'
import EntryEditor from '../shared/EntryEditor.vue'
import LongText from '../shared/LongText.vue'
import { IconEdit, IconShare } from '../shared/icons'

/** `edit` answers whether the new text is saved */
const props = defineProps<{ quotes: Quote[]; edit: (quote: Quote, text: string) => Promise<boolean> }>()
/** What is typed and not added yet outlives the closed sheet */
const draft = defineModel<string>('draft', { required: true })
const emit = defineEmits<{
  add: [text: string]
  share: [quote: Quote]
  remove: [quote: Quote]
}>()
const { t } = useI18n()

const editingId = ref<number | null>(null)

async function save(quote: Quote, text: string) {
  if (await props.edit(quote, text)) editingId.value = null
}

function add() {
  const text = draft.value.trim()
  if (!text) return
  emit('add', text)
  draft.value = ''
}
</script>

<template>
  <div>
    <ul class="m-0 max-h-[45dvh] list-none overflow-y-auto p-0">
      <li v-for="quote in quotes" :key="quote.id" data-testid="quote">
        <EntryEditor
          v-if="editingId === quote.id"
          class="px-3 py-2"
          :text="quote.text"
          :label="t('memory.quote')"
          @save="save(quote, $event)"
          @cancel="editingId = null"
          @remove="(emit('remove', quote), (editingId = null))"
        />
        <div v-else class="flex items-start">
          <LongText class="min-w-0 flex-1 px-3 py-3 text-[14px] leading-relaxed text-(--t1)" :text="quote.text" />
          <button
            class="flex h-12 w-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3)"
            :aria-label="t('book.share')"
            @click="emit('share', quote)"
          >
            <IconShare :size="16" />
          </button>
          <button
            class="flex h-12 w-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3)"
            :aria-label="t('book.edit')"
            @click="editingId = quote.id"
          >
            <IconEdit :size="16" />
          </button>
        </div>
      </li>
    </ul>
    <form v-if="editingId === null" class="px-3 pt-2" @submit.prevent="add">
      <textarea
        v-model="draft"
        rows="3"
        maxlength="10000"
        class="input-field w-full resize-none p-3.5 leading-relaxed"
        :placeholder="t('book.newQuote')"
        :aria-label="t('book.newQuote')"
      />
      <button type="submit" class="btn btn-primary mt-2 min-h-11" :disabled="!draft.trim()">{{ t('book.add') }}</button>
    </form>
  </div>
</template>
