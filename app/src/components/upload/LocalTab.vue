<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { saveErrorText, useLocalBooks } from '@/composables/useLocalBooks'
import { useChapterFiles, useGuessedMeta } from '@/composables/useChapterFiles'
import { usePlayer } from '@/composables/usePlayer'
import { AUDIO_ACCEPT, isAudioFile } from '@/utils/audioFiles'
import { IconUpload, IconSmartphone } from '@/components/shared/icons'
import CoverPicker from './CoverPicker.vue'
import FileList from './FileList.vue'

const router = useRouter()
const toast = useToast()
const player = usePlayer()
const { t } = useI18n()
const { addLocalBook } = useLocalBooks()

const localTitle = ref('')
const localAuthor = ref('')
const { files: localFiles, add: addFiles, move: moveFile, remove: removeFile } = useChapterFiles(isAudioFile)
useGuessedMeta(localFiles, localTitle, localAuthor)
const localCover = ref('')
const addingLocal = ref(false)
const added = ref(false)

/** Something is entered and not saved yet */
const dirty = defineModel<boolean>('dirty', { default: false })
const entered = computed(() => !!(localTitle.value || localAuthor.value || localCover.value || localFiles.value.length))
watch([entered, added], () => (dirty.value = entered.value && !added.value), { flush: 'sync' })

function onLocalFilesChange(e: Event) {
  const input = e.target as HTMLInputElement
  addFiles(input.files ?? [])
  input.value = ''
}

async function handleAddLocal() {
  addingLocal.value = true
  try {
    const localBook = await addLocalBook(localFiles.value, {
      title: localTitle.value.trim(),
      author: localAuthor.value.trim(),
      coverDataUrl: localCover.value || undefined,
    })
    added.value = true
    toast.success(t('upload.successLocal'))

    // Autoplay: convert local book to Book shape and start playing
    try {
      const book = {
        id: localBook.id,
        title: localBook.title,
        author: localBook.author,
        folder: '',
        category: '',
        reader: '',
        path: '',
        progress: 0,
        tags: [] as string[],
        note: '',
        mp3_count: localBook.tracks.length,
      }
      await player.loadBook(book, undefined, true)
      router.replace(`/book/${localBook.id}`)
    } catch {
      router.replace('/my-library')
    }
  } catch (e: unknown) {
    toast.error(saveErrorText(e, t, 'upload.errAddFailed'))
  } finally {
    addingLocal.value = false
  }
}
</script>

<template>
  <div class="max-w-xl space-y-5">
    <div class="card space-y-4 px-5 py-5">
      <!-- Title -->
      <div>
        <label for="local-book-title" class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{
          t('upload.labelTitle')
        }}</label>
        <input
          id="local-book-title"
          v-model="localTitle"
          type="text"
          :placeholder="t('upload.placeholderBookTitle')"
          class="input-field w-full px-3.5 py-2.5"
        />
      </div>

      <!-- Author -->
      <div>
        <label for="local-book-author" class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{
          t('upload.labelAuthor')
        }}</label>
        <input
          id="local-book-author"
          v-model="localAuthor"
          type="text"
          :placeholder="t('upload.placeholderAuthor')"
          class="input-field w-full px-3.5 py-2.5"
        />
      </div>
    </div>

    <!-- Audio files -->
    <div class="card px-5 py-5">
      <p class="mb-3 text-[12px] font-semibold text-(--t2)">{{ t('upload.labelMp3') }}</p>
      <label class="btn btn-ghost min-h-11">
        <IconUpload :size="14" />
        {{ t('upload.selectFiles') }}
        <input type="file" :accept="AUDIO_ACCEPT" multiple class="hidden" @change="onLocalFilesChange" />
      </label>
      <FileList v-if="localFiles.length" class="mt-4" :files="localFiles" @move="moveFile" @remove="removeFile" />
    </div>

    <!-- Cover -->
    <div class="card px-5 py-5">
      <p class="mb-3 text-[12px] font-semibold text-(--t2)">{{ t('upload.labelCover') }}</p>
      <CoverPicker v-model="localCover" />
    </div>

    <!-- Add button -->
    <button
      class="btn btn-primary w-full justify-center text-[14px]"
      :disabled="addingLocal || !localTitle.trim() || localFiles.length === 0"
      @click="handleAddLocal"
    >
      <IconSmartphone v-if="!addingLocal" :size="16" />
      <span v-if="addingLocal">{{ t('upload.addingLocal') }}</span>
      <span v-else>{{ t('upload.addLocalBtn') }}</span>
    </button>
  </div>
</template>
