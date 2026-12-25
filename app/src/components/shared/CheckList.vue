<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { matchesQuery } from '../../utils/search'
import { IconCheck, IconEdit, IconPlus } from './icons'
import EntryEditor from './EntryEditor.vue'

export interface CheckItem {
  key: string
  label: string
  note?: string
  checked: boolean
}

/** Things to tick, found by typing. `editable`: a name that is not there can be added, the others changed */
const props = defineProps<{ items: CheckItem[]; placeholder: string; editable?: boolean }>()
const emit = defineEmits<{
  toggle: [key: string]
  add: [name: string]
  rename: [key: string, name: string]
  remove: [key: string]
}>()
const { t } = useI18n()

const PAGE = 100
const shown = ref(PAGE)
const text = ref('')
watch(text, () => (shown.value = PAGE))
const editing = ref('')

const found = computed(() => props.items.filter((item) => matchesQuery(text.value, item.label, item.note)))
const isNew = computed(() => {
  const name = text.value.trim().toLocaleLowerCase()
  return !!props.editable && !!name && !props.items.some((item) => item.label.toLocaleLowerCase() === name)
})

function submit() {
  if (isNew.value) emit('add', text.value.trim())
  else if (found.value.length === 1) emit('toggle', found.value[0]!.key)
  else return
  text.value = ''
}
</script>

<template>
  <div>
    <form class="flex gap-2 px-3 pb-2" @submit.prevent="submit">
      <input
        v-model="text"
        type="text"
        maxlength="100"
        class="input-field min-h-11 min-w-0 flex-1 px-3.5"
        :placeholder="placeholder"
        :aria-label="placeholder"
      />
      <button
        v-if="editable"
        type="submit"
        class="btn btn-primary min-h-11"
        :disabled="!isNew"
        :aria-label="t('book.add')"
      >
        <IconPlus :size="16" />
      </button>
    </form>
    <ul class="m-0 max-h-[50dvh] list-none overflow-y-auto p-0">
      <li v-for="item in found.slice(0, shown)" :key="item.key">
        <EntryEditor
          v-if="editing === item.key"
          class="px-3 py-2"
          line
          :text="item.label"
          :label="placeholder"
          @save="((name) => (emit('rename', item.key, name), (editing = '')))($event)"
          @cancel="editing = ''"
          @remove="(emit('remove', item.key), (editing = ''))"
        />
        <div v-else class="flex items-center">
          <button
            type="button"
            role="checkbox"
            :aria-checked="item.checked"
            class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left hover:bg-white/[0.04]"
            @click="emit('toggle', item.key)"
          >
            <span
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border"
              :class="item.checked ? 'border-(--accent) bg-(--accent) text-(--bg)' : 'border-white/25'"
            >
              <IconCheck v-if="item.checked" :size="12" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[14px] text-(--t1)">{{ item.label }}</span>
              <span v-if="item.note" class="block truncate text-[12px] text-(--t3)">{{ item.note }}</span>
            </span>
          </button>
          <button
            v-if="editable"
            type="button"
            class="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-(--t3)"
            :aria-label="`${t('book.edit')}: ${item.label}`"
            @click="editing = item.key"
          >
            <IconEdit :size="16" />
          </button>
        </div>
      </li>
      <li v-if="found.length > shown">
        <button type="button" class="btn btn-ghost min-h-11 w-full justify-center" @click="shown += PAGE">
          {{ t('memory.more') }}
        </button>
      </li>
    </ul>
  </div>
</template>
