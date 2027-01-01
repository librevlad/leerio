<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBackLayer } from '../../composables/useBackLayers'
import { useTapOutside } from '../../composables/useTapOutside'

/** Text of an entry being changed. `line`: a name, saved by Enter as well. `optional`: the entry stays without it */
const props = withDefaults(
  defineProps<{ text: string; label: string; line?: boolean; optional?: boolean; removable?: boolean }>(),
  { removable: true },
)
const emit = defineEmits<{ save: [text: string]; cancel: []; remove: [] }>()
const { t } = useI18n()

const draft = ref(props.text)
const vFocus = { mounted: (el: HTMLElement) => el.focus({ preventScroll: true }) }

function save() {
  const text = draft.value.trim()
  if (!text && !props.optional) return
  if (text === props.text) emit('cancel')
  else emit('save', text)
}

const form = ref<HTMLElement>()
function leave() {
  if (draft.value.trim() === props.text || confirm(t('common.discardConfirm'))) emit('cancel')
}
useBackLayer(() => true, leave)
useTapOutside(form, leave)
</script>

<template>
  <form ref="form" @submit.prevent="save" @keydown.esc.stop="leave">
    <input
      v-if="line"
      v-model="draft"
      v-focus
      type="text"
      maxlength="100"
      class="input-field min-h-11 w-full px-3.5"
      :aria-label="label"
    />
    <textarea
      v-else
      v-model="draft"
      v-focus
      rows="4"
      maxlength="10000"
      class="input-field w-full resize-y p-3.5 leading-relaxed"
      :aria-label="label"
    />
    <div class="mt-2 flex items-center gap-2">
      <button type="submit" class="btn btn-primary min-h-11" :disabled="!optional && !draft.trim()">
        {{ t('common.save') }}
      </button>
      <button type="button" class="btn btn-ghost min-h-11" @click="emit('cancel')">{{ t('common.cancel') }}</button>
      <button
        v-if="removable"
        type="button"
        class="ml-auto min-h-11 cursor-pointer border-0 bg-transparent px-2 text-[13px] text-red-400"
        @click="emit('remove')"
      >
        {{ t('common.delete') }}
      </button>
    </div>
  </form>
</template>
