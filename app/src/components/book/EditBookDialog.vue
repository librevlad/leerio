<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ open: boolean; title: string; author: string; busy: boolean }>()
const emit = defineEmits<{ close: []; save: [title: string, author: string] }>()
const { t } = useI18n()

const draftTitle = ref('')
const draftAuthor = ref('')
const canSave = computed(() => !!draftTitle.value.trim() && !props.busy)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    draftTitle.value = props.title
    draftAuthor.value = props.author
  },
  { immediate: true },
)

function save() {
  if (canSave.value) emit('save', draftTitle.value.trim(), draftAuthor.value.trim())
}
</script>

<template>
  <Teleport to="body">
    <transition name="dialog">
      <div
        v-if="open"
        class="fixed inset-0 z-[200] flex items-center justify-center p-4"
        @keydown.esc="emit('close')"
        @click.self="emit('close')"
      >
        <div class="pointer-events-none absolute inset-0 bg-black/60 backdrop-blur-sm" />
        <form
          role="dialog"
          aria-modal="true"
          :aria-label="t('book.edit')"
          class="relative w-full max-w-sm space-y-4 rounded-2xl border border-(--border) p-5"
          style="background: var(--card-solid)"
          @submit.prevent="save"
        >
          <label class="block">
            <span class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('narrate.labelTitle') }}</span>
            <input
              v-model="draftTitle"
              name="title"
              type="text"
              maxlength="300"
              class="input-field w-full px-3.5 py-2.5"
              autofocus
            />
          </label>
          <label class="block">
            <span class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('narrate.labelAuthor') }}</span>
            <input
              v-model="draftAuthor"
              name="author"
              type="text"
              maxlength="300"
              class="input-field w-full px-3.5 py-2.5"
            />
          </label>
          <div class="flex gap-2">
            <button type="button" class="btn btn-ghost min-h-11 flex-1 justify-center" @click="emit('close')">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="btn btn-primary min-h-11 flex-1 justify-center" :disabled="!canSave">
              {{ t('common.save') }}
            </button>
          </div>
        </form>
      </div>
    </transition>
  </Teleport>
</template>
