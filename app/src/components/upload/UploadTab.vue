<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { useTracking } from '@/composables/useTelemetry'
import { usePlayer } from '@/composables/usePlayer'
import { useChapterFiles } from '@/composables/useChapterFiles'
import { api, apiUrl } from '@/api'
import { ApiError } from '@/utils/apiError'
import { errorText } from '@/utils/errorText'
import { UPLOAD_ACCEPT, UPLOAD_FORMATS, guessBookMeta, isUploadable } from '@/utils/audioFiles'
import ProgressBar from '@/components/shared/ProgressBar.vue'
import PaywallModal from '@/components/shared/PaywallModal.vue'
import FileList from './FileList.vue'
import { IconUpload, IconMusic, IconCheck } from '@/components/shared/icons'

const router = useRouter()
const { track } = useTracking()
const player = usePlayer()
const toast = useToast()
const { t } = useI18n()

// ── Upload state ──
const touched = ref(false)
const uploadTitle = ref('')
const uploadAuthor = ref('')
const uploadReader = ref('')
const { files: uploadFiles, add: addFiles, move: moveFile, remove: removeFile } = useChapterFiles(isUploadable)
const uploadCover = ref<File | null>(null)
const uploading = ref(false)
const uploadProgress = ref(0)
const dragOver = ref(false)
const showPaywall = ref(false)

/** Something is entered and not sent yet */
const dirty = defineModel<boolean>('dirty', { default: false })
const uploaded = ref(false)
const entered = computed(
  () =>
    !!(uploadTitle.value || uploadAuthor.value || uploadReader.value || uploadCover.value || uploadFiles.value.length),
)
watch([entered, uploaded], () => (dirty.value = entered.value && !uploaded.value), { flush: 'sync' })

function addAudioFiles(files: FileList) {
  addFiles(files)
  const first = uploadFiles.value[0]
  if (uploadTitle.value || !first) return
  const meta = guessBookMeta(first)
  uploadTitle.value = meta.title
  uploadAuthor.value ||= meta.author
}

function onFilesChange(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files) addAudioFiles(input.files)
  input.value = ''
}

function onDrop(e: DragEvent) {
  dragOver.value = false
  if (!e.dataTransfer?.files) return
  addAudioFiles(e.dataTransfer.files)
}

function onCoverChange(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.[0]) {
    uploadCover.value = input.files[0]
  }
}

async function handleUpload() {
  uploading.value = true
  uploadProgress.value = 0
  track('upload_started', { files: uploadFiles.value.length })

  try {
    const formData = new FormData()
    formData.append('title', uploadTitle.value.trim())
    formData.append('author', uploadAuthor.value.trim())
    formData.append('reader', uploadReader.value.trim())
    for (const f of uploadFiles.value) {
      formData.append('files', f)
    }
    if (uploadCover.value) {
      formData.append('cover', uploadCover.value)
    }

    // Upload with progress tracking
    const uploadResult = await new Promise<{ id: string; slug: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', apiUrl('/user/books'))
      xhr.withCredentials = true
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) uploadProgress.value = Math.round((e.loaded / e.total) * 100)
      }
      xhr.onload = () => {
        if (xhr.status >= 400) reject(new ApiError(xhr.status, xhr.responseText))
        else {
          try {
            resolve(JSON.parse(xhr.responseText))
          } catch {
            resolve({ id: '', slug: '' })
          }
        }
      }
      xhr.onerror = () => reject(new TypeError('Network error'))
      xhr.send(formData)
    })

    track('upload_completed', { files: uploadFiles.value.length })
    uploaded.value = true
    toast.success(t('upload.successUploaded'))

    // Autoplay: load the uploaded book and start playing immediately
    if (uploadResult.id) {
      try {
        const book = await api.getBook(uploadResult.id)
        await player.loadBook(book, undefined, true)
        router.push(`/book/${uploadResult.id}`)
      } catch {
        router.push('/my-library')
      }
    } else {
      router.push('/my-library')
    }
  } catch (e: unknown) {
    track('upload_failed', { reason: e instanceof Error ? e.message : 'unknown' })
    if (e instanceof ApiError && e.status === 403) showPaywall.value = true
    else toast.error(errorText(e))
  } finally {
    uploading.value = false
    uploadProgress.value = 0
  }
}
</script>

<template>
  <div class="max-w-xl space-y-5">
    <div class="card space-y-4 px-5 py-5">
      <!-- Title -->
      <div>
        <label class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('upload.labelTitle') }}</label>
        <input
          v-model="uploadTitle"
          type="text"
          :placeholder="t('upload.placeholderTitle')"
          class="input-field w-full px-3.5 py-2.5"
          :class="{ 'border-red-400/50': touched && !uploadTitle.trim() }"
          @blur="touched = true"
        />
        <p v-if="touched && !uploadTitle.trim()" class="mt-1 text-[11px] text-red-400">
          {{ t('upload.titleRequired') }}
        </p>
      </div>

      <!-- Author -->
      <div>
        <label class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('upload.labelAuthor') }}</label>
        <input
          v-model="uploadAuthor"
          type="text"
          :placeholder="t('upload.placeholderAuthor')"
          class="input-field w-full px-3.5 py-2.5"
        />
      </div>

      <!-- Reader -->
      <div>
        <label class="mb-1.5 block text-[12px] font-semibold text-(--t2)">{{ t('upload.labelReader') }}</label>
        <input
          v-model="uploadReader"
          type="text"
          :placeholder="t('upload.placeholderReader')"
          class="input-field w-full px-3.5 py-2.5"
        />
      </div>
    </div>

    <!-- Audio files -->
    <div class="card px-5 py-5">
      <label class="mb-3 block text-[12px] font-semibold text-(--t2)">{{ t('upload.labelMp3') }}</label>
      <div
        class="rounded-xl border-2 border-dashed p-8 text-center transition-all duration-200"
        :class="
          dragOver
            ? 'border-(--accent) bg-(--accent-soft)'
            : 'border-(--border) hover:border-white/15 hover:bg-white/[0.02]'
        "
        @dragover.prevent="dragOver = true"
        @dragleave="dragOver = false"
        @drop.prevent="onDrop"
      >
        <div class="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-white/[0.06]">
          <IconMusic :size="24" class="text-(--t2)" />
        </div>
        <p class="mb-3 hidden text-[13px] font-medium text-(--t2) lg:block">{{ t('upload.dragDrop') }}</p>
        <label
          class="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg bg-(--accent-soft) px-4 py-2 text-[12px] font-medium text-(--accent) transition-all hover:bg-(--accent)/20"
        >
          <IconUpload :size="14" />
          {{ t('upload.selectFiles') }}
          <input type="file" :accept="UPLOAD_ACCEPT" multiple class="hidden" @change="onFilesChange" />
        </label>
        <p class="mt-2 text-[11px] text-(--t3)">{{ UPLOAD_FORMATS }}</p>
      </div>

      <FileList v-if="uploadFiles.length" class="mt-4" :files="uploadFiles" @move="moveFile" @remove="removeFile" />
    </div>

    <!-- Cover -->
    <div class="card px-5 py-5">
      <label class="mb-3 block text-[12px] font-semibold text-(--t2)">{{ t('upload.labelCover') }}</label>
      <label
        class="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-(--border) px-4 py-3 text-[12px] text-(--t3) transition-all hover:border-white/15 hover:bg-white/[0.02]"
      >
        <IconUpload :size="14" />
        {{ uploadCover ? uploadCover.name : t('upload.selectImage') }}
        <input type="file" accept="image/*" class="hidden" @change="onCoverChange" />
      </label>
      <div v-if="uploadCover" class="mt-2 flex items-center gap-1.5 text-[11px] text-emerald-400">
        <IconCheck :size="12" />
        {{ t('upload.coverSelected') }}
      </div>
    </div>

    <!-- Upload button -->
    <button
      class="btn btn-primary w-full justify-center text-[14px]"
      :disabled="uploading || !uploadTitle.trim() || uploadFiles.length === 0"
      @click="handleUpload"
    >
      <IconUpload v-if="!uploading" :size="16" />
      <span v-if="uploading && uploadProgress > 0">{{ uploadProgress }}%</span>
      <span v-else-if="uploading">{{ t('upload.uploadingIndeterminate') }}</span>
      <span v-else>{{ t('upload.uploadBtn') }}</span>
    </button>
    <ProgressBar v-if="uploading" :percent="uploadProgress" height="h-1" class="mt-2" />

    <PaywallModal :open="showPaywall" reason="books" @close="showPaywall = false" />
  </div>
</template>
