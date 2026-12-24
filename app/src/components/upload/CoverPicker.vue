<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from '@/composables/useToast'
import { smallCover } from '@/utils/cover'
import { IconUpload, IconX } from '@/components/shared/icons'

/** Cover of a device book as a small data URL, empty when there is none */
const cover = defineModel<string>({ required: true })
const { t } = useI18n()
const toast = useToast()

let pickOp = 0
const input = ref<HTMLInputElement>()

async function onChange() {
  const file = input.value?.files?.[0]
  input.value!.value = ''
  if (!file) return
  const op = ++pickOp
  try {
    const picked = await smallCover(file)
    if (op === pickOp) cover.value = picked
  } catch {
    toast.error(t('upload.errImage'))
  }
}

function clear() {
  pickOp++
  cover.value = ''
}
</script>

<template>
  <div class="flex items-center gap-3">
    <img v-if="cover" :src="cover" alt="" class="h-16 w-16 shrink-0 rounded-lg object-cover" />
    <button type="button" class="btn btn-ghost min-h-11" @click="input?.click()">
      <IconUpload :size="14" />
      {{ cover ? t('upload.changeCover') : t('upload.selectImage') }}
    </button>
    <button
      v-if="cover"
      type="button"
      class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:bg-white/10"
      :aria-label="t('upload.removeCover')"
      @click="clear"
    >
      <IconX :size="16" />
    </button>
    <input ref="input" type="file" accept="image/*" class="hidden" @change="onChange" />
  </div>
</template>
