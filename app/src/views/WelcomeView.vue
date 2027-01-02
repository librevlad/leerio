<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { Capacitor } from '@capacitor/core'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useBackLayer } from '../composables/useBackLayers'
import { usePlayer } from '../composables/usePlayer'
import { useToast } from '../composables/useToast'
import { useTracking } from '../composables/useTelemetry'
import { saveErrorText, useLocalBooks } from '../composables/useLocalBooks'
import { useChapterFiles } from '../composables/useChapterFiles'
import { AUDIO_ACCEPT, AUDIO_FORMATS, guessBookMeta, isAudioFile, stripAudioExtension } from '../utils/audioFiles'
import { deviceBook } from '../utils/deviceBook'
import { STORAGE } from '../constants/storage'
import FileList from '../components/upload/FileList.vue'
import { IconFolder, IconMicrophone, IconUpload } from '../components/shared/icons'

const router = useRouter()
const { t } = useI18n()
const toast = useToast()
const { track } = useTracking()
const { addLocalBook } = useLocalBooks()
const player = usePlayer()

onMounted(() => track('onboarding_started'))

const isNative = Capacitor.isNativePlatform()

// The app offers every way to add books on the first step; the site goes on to picking the files
const step = ref(1)
const { files, add: addFiles, move: moveFile, remove: removeFile } = useChapterFiles(isAudioFile)
const uploading = ref(false)

/** With no name in common the book is called by its first file: there is no title field here */
const bookMeta = computed(() => {
  const { title, author } = guessBookMeta(files.value)
  return { title: title || stripAudioExtension(files.value[0]?.name ?? ''), author }
})

const goTo = (to: 1 | 2 | 3) => () => {
  step.value = to
}
useBackLayer(() => step.value > 1, goTo(1))
useBackLayer(() => step.value > 2, goTo(2))

function handleFileInput(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files) addFiles(input.files)
  input.value = ''
}

function pickFolder() {
  const input = document.createElement('input')
  input.type = 'file'
  input.setAttribute('webkitdirectory', '')
  input.setAttribute('directory', '')
  input.multiple = true
  input.onchange = () => {
    if (input.files) addFiles(input.files)
  }
  input.click()
}

// Scanning is how APK users finish onboarding — mark it done first,
// otherwise the router's onboarding guard bounces /scan-results back to /welcome
function scanDevice() {
  track('onboarding_completed', { files: 0, scan: true })
  localStorage.setItem(STORAGE.ONBOARDED, '1')
  router.push('/scan-results')
}

function openFirstAction(path: '/upload' | '/narrate' | '/my-library') {
  track('onboarding_completed', { files: 0, action: path })
  localStorage.setItem(STORAGE.ONBOARDED, '1')
  router.push(path === '/upload' ? { path, query: { tab: 'local' } } : path)
}

async function finish() {
  if (files.value.length) {
    uploading.value = true
    try {
      const book = await addLocalBook(files.value, bookMeta.value)
      void player.loadBook(deviceBook(book), undefined, true)
      toast.success(t('upload.successLocal'))
    } catch (e) {
      toast.error(saveErrorText(e, t, 'upload.errAddFailed'))
      return
    } finally {
      uploading.value = false
    }
  }

  track('onboarding_completed', { files: files.value.length })
  localStorage.setItem(STORAGE.ONBOARDED, '1')
  router.push(files.value.length ? '/my-library' : '/library')
}
</script>

<template>
  <div class="flex min-h-dvh min-h-screen items-center justify-center px-4" style="background: var(--bg)">
    <!-- Subtle glow -->
    <div
      class="pointer-events-none absolute inset-0"
      style="background: radial-gradient(ellipse 60% 50% at 50% 30%, rgba(255, 138, 0, 0.06) 0%, transparent 70%)"
    />

    <div class="relative w-full max-w-md">
      <!-- Progress dots -->
      <div v-if="!isNative" class="mb-8 flex justify-center gap-2">
        <div
          v-for="i in 3"
          :key="i"
          class="h-1.5 rounded-full transition-all duration-300"
          :class="i === step ? 'w-6 bg-(--accent)' : i < step ? 'w-1.5 bg-(--accent)' : 'w-1.5 bg-white/10'"
        />
      </div>

      <!-- Step 1: Value prop -->
      <transition name="tab-fade" mode="out-in">
        <div v-if="step === 1" key="step1" class="text-center">
          <div
            class="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-2xl text-[40px]"
            style="background: var(--accent-soft)"
          >
            🎧
          </div>
          <h1 class="text-[22px] font-extrabold tracking-tight text-(--t1)">
            {{ t(isNative ? 'welcome.addBooksTitle' : 'welcome.title') }}
          </h1>
          <div v-if="isNative" class="mt-8 space-y-2 text-left">
            <button class="btn btn-primary w-full justify-start gap-3 py-3" @click="scanDevice">
              <IconFolder :size="20" />
              {{ t('welcome.scanDevice') }}
            </button>
            <button class="btn btn-ghost w-full justify-start gap-3 py-3" @click="openFirstAction('/upload')">
              <IconUpload :size="20" />
              {{ t('welcome.chooseFiles') }}
            </button>
            <button class="btn btn-ghost w-full justify-start gap-3 py-3" @click="openFirstAction('/narrate')">
              <IconMicrophone :size="20" />
              {{ t('welcome.narrateNow') }}
            </button>
          </div>
          <button v-else class="btn btn-primary mt-8 w-full justify-center py-3 text-[15px]" @click="goTo(2)()">
            {{ t('welcome.continue') }}
          </button>
          <button class="mt-3 min-h-11 px-4 text-[13px] text-(--t2)" @click="openFirstAction('/my-library')">
            {{ t('welcome.skip') }}
          </button>
        </div>

        <!-- Step 2: Add books -->
        <div v-else-if="step === 2" key="step2">
          <h1 class="font-display mb-6 text-center text-[20px] font-extrabold tracking-tight text-(--t1)">
            {{ t('welcome.addBooksTitle') }}
          </h1>

          <!-- Choose files -->
          <button
            v-ripple
            class="mb-2.5 flex w-full items-center gap-3 rounded-xl px-4 py-3.5 text-left text-white"
            style="background: var(--gradient-accent)"
            @click="($refs.fileInput as HTMLInputElement)?.click()"
          >
            <input ref="fileInput" type="file" :accept="AUDIO_ACCEPT" multiple hidden @change="handleFileInput" />
            <span class="text-[22px]">📄</span>
            <div>
              <div class="text-[14px] font-semibold">{{ t('welcome.chooseFiles') }}</div>
              <div class="mt-0.5 text-[11px] opacity-80">{{ AUDIO_FORMATS }}</div>
            </div>
          </button>

          <!-- Choose folder -->
          <button
            v-ripple
            class="mb-4 flex w-full items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.05] px-4 py-3.5 text-left"
            @click="pickFolder"
          >
            <span class="text-[22px]">📂</span>
            <div class="text-[14px] font-semibold text-(--t1)">{{ t('welcome.chooseFolder') }}</div>
          </button>

          <FileList
            v-if="files.length"
            class="mb-4 max-h-[40vh] overflow-y-auto"
            :files="files"
            @move="moveFile"
            @remove="removeFile"
          />

          <button
            v-if="files.length"
            v-ripple
            class="btn btn-primary mt-2 w-full justify-center py-3 text-[15px]"
            @click="goTo(3)()"
          >
            {{ t('welcome.continue') }}
          </button>

          <div class="mt-3 flex justify-center gap-4">
            <button class="min-h-11 px-3 text-[12px] text-(--t3) hover:text-(--t2)" @click="goTo(1)()">
              {{ t('common.back') }}
            </button>
            <button
              v-if="!files.length"
              class="min-h-11 px-3 text-[12px] text-(--t3) hover:text-(--t2)"
              @click="finish"
            >
              {{ t('welcome.skip') }}
            </button>
          </div>
        </div>

        <!-- Step 3: the book to be added -->
        <div v-else key="step3" class="text-center">
          <div
            class="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-2xl text-[40px]"
            style="background: var(--accent-soft)"
          >
            📖
          </div>
          <h1 class="line-clamp-3 text-[22px] font-extrabold tracking-tight break-words text-(--t1)">
            {{ bookMeta.title }}
          </h1>
          <p class="mt-2 text-[13px] text-(--accent)">
            {{ t('welcome.filesReady', { n: files.length }) }}
          </p>
          <button
            v-ripple
            class="btn btn-primary mt-8 w-full justify-center py-3 text-[15px]"
            :disabled="uploading"
            @click="finish"
          >
            {{ uploading ? t('upload.addingLocal') : t('welcome.start') }}
          </button>
          <button class="mt-2 min-h-11 w-full text-center text-[12px] text-(--t3) hover:text-(--t2)" @click="goTo(2)()">
            {{ t('common.back') }}
          </button>
        </div>
      </transition>
    </div>
  </div>
</template>
