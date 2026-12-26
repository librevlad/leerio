<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onAccountLeaving } from '../../composables/useAccountData'
import { mergeText } from '../../utils/merge'

/** Typed text saves itself, together with the one it was typed over: a note is not lost to a stray tap, a closed app or a sign-out in another window */
const props = defineProps<{ note: string; draft?: string }>()
const emit = defineEmits<{ save: [note: string, from: string]; close: [] }>()
const { t } = useI18n()

const PAUSE_MS = 800

const text = ref(props.draft ?? props.note)
const vFocus = { mounted: (el: HTMLElement) => text.value || el.focus() }

let saved = props.note
const own = new Set([saved])
function save() {
  const note = text.value.trim()
  if (note === saved) return
  emit('save', note, saved)
  saved = note
  own.add(note)
}

/** An emptied field may be a new beginning: the note is deleted when the editor closes */
const saveTyped = () => text.value.trim() && save()

let pause: ReturnType<typeof setTimeout> | undefined
watch(text, () => {
  clearTimeout(pause)
  pause = setTimeout(saveTyped, PAUSE_MS)
})

// Changed on another device while it is open here
watch(
  () => props.note,
  (theirs) => {
    if (own.has(theirs)) return
    text.value = mergeText({ base: saved, mine: text.value.trim(), theirs }) ?? ''
    saved = theirs
    own.add(theirs)
  },
)

function remove() {
  text.value = ''
  emit('close')
}

const onHide = () => document.visibilityState === 'hidden' && saveTyped()
let offLeaving: (() => void) | undefined
onMounted(() => {
  document.addEventListener('visibilitychange', onHide)
  offLeaving = onAccountLeaving(saveTyped)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onHide)
  clearTimeout(pause)
  offLeaving?.()
  if (props.draft !== undefined) emit('save', text.value.trim(), saved)
  else save()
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
