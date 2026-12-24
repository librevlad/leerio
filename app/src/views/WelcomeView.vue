<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { Capacitor } from '@capacitor/core'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useToast } from '../composables/useToast'
import { useTracking } from '../composables/useTelemetry'
import { saveErrorText, useLocalBooks } from '../composables/useLocalBooks'
import { useChapterFiles } from '../composables/useChapterFiles'
import { AUDIO_ACCEPT, AUDIO_FORMATS, guessBookMeta, isAudioFile } from '../utils/audioFiles'
import { STORAGE } from '../constants/storage'
import FileList from '../components/upload/FileList.vue'
import { IconFolder, IconMicrophone, IconUpload } from '../components/shared/icons'

const router = useRouter()
const { t } = useI18n()
const toast = useToast()
const { track } = useTracking()
const { addLocalBook } = useLocalBooks()

onMounted(() => track('onboarding_started'))

const isNative = Capacitor.isNativePlatform()

const step = ref(1)
const { files, add: addFiles, move: moveFile, remove: removeFile } = useChapterFiles(isAudioFile)
const uploading = ref(false)

function next() {
  if (step.value < 3) step.value++
}

function prev() {
  if (step.value > 1) step.value--
}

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
  const [first] = files.value
  if (first) {
    uploading.value = true
    try {
      await addLocalBook(files.value, guessBookMeta(first))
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
  router.push(first || isNative ? '/my-library' : '/library')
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
      <div class="mb-8 flex justify-center gap-2">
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
          <h1 class="text-[22px] font-extrabold tracking-tight text-(--t1)">{{ t('welcome.title') }}</h1>
          <p class="mt-3 text-[14px] leading-relaxed text-(--t2)">{{ t('welcome.subtitle') }}</p>
          <div class="mt-8 space-y-2 text-left">
            <button v-if="isNative" class="btn btn-primary w-full justify-start gap-3 py-3" @click="scanDevice">
              <IconFolder :size="20" />
              {{ t('welcome.scanDevice') }}
            </button>
            <button class="btn btn-ghost w-full justify-start gap-3 py-3" @click="openFirstAction('/upload')">
              <IconUpload :size="20" />
              {{ t('welcome.chooseFiles') }}
            </button>
            <button
              v-if="isNative"
              class="btn btn-ghost w-full justify-start gap-3 py-3"
              @click="openFirstAction('/narrate')"
            >
              <IconMicrophone :size="20" />
              {{ t('welcome.narrateNow') }}
            </button>
          </div>
          <button class="mt-3 min-h-11 px-4 text-[13px] text-(--t2)" @click="openFirstAction('/my-library')">
            {{ t('welcome.skip') }}
          </button>
          <button class="block min-h-11 w-full text-[12px] text-(--t3)" @click="next">
            {{ t('welcome.continue') }}
          </button>
        </div>

        <!-- Step 2: Add books -->
        <div v-else-if="step === 2" key="step2">
          <h1 class="font-display mb-6 text-center text-[20px] font-extrabold tracking-tight text-(--t1)">
            {{ t('welcome.addBooksTitle') }}
          </h1>

          <!-- Scan device (APK only) -->
          <button
            v-if="isNative"
            v-ripple
            class="mb-2.5 flex w-full items-center gap-3 rounded-xl px-4 py-3.5 text-left text-white"
            style="background: var(--gradient-accent)"
            @click="scanDevice"
          >
            <span class="text-[22px]">📱</span>
            <div class="text-[14px] font-semibold">{{ t('welcome.scanDevice') }}</div>
          </button>

          <!-- Choose files -->
          <button
            v-ripple
            class="mb-2.5 flex w-full items-center gap-3 rounded-xl border px-4 py-3.5 text-left"
            :class="isNative ? 'border-white/[0.08] bg-white/[0.05]' : ''"
            :style="!isNative ? 'background: var(--gradient-accent); color: white' : ''"
            @click="($refs.fileInput as HTMLInputElement)?.click()"
          >
            <input ref="fileInput" type="file" :accept="AUDIO_ACCEPT" multiple hidden @change="handleFileInput" />
            <span class="text-[22px]">📄</span>
            <div>
              <div class="text-[14px] font-semibold" :class="isNative ? 'text-(--t1)' : ''">
                {{ t('welcome.chooseFiles') }}
              </div>
              <div class="mt-0.5 text-[11px]" :class="isNative ? 'text-(--t3)' : 'opacity-80'">
                {{ AUDIO_FORMATS }}
              </div>
            </div>
          </button>

          <!-- Choose folder (web only — webkitdirectory not supported in APK WebView) -->
          <button
            v-if="!isNative"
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
            @click="next"
          >
            {{ t('welcome.continue') }}
          </button>

          <div class="mt-3 flex justify-center gap-4">
            <button class="min-h-11 px-3 text-[12px] text-(--t3) hover:text-(--t2)" @click="prev">
              {{ t('common.back') }}
            </button>
            <button class="min-h-11 px-3 text-[12px] text-(--t3) hover:text-(--t2)" @click="next">
              {{ t('welcome.skip') }} →
            </button>
          </div>
        </div>

        <!-- Step 3: Done -->
        <div v-else key="step3" class="text-center">
          <div
            class="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-2xl text-[40px]"
            style="background: var(--accent-soft)"
          >
            ✨
          </div>
          <h1 class="text-[22px] font-extrabold tracking-tight text-(--t1)">{{ t('welcome.doneTitle') }}</h1>
          <p class="mt-3 text-[14px] leading-relaxed text-(--t2)">{{ t('welcome.doneSubtitle') }}</p>
          <p v-if="files.length" class="mt-2 text-[13px] text-(--accent)">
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
          <button class="mt-2 min-h-11 w-full text-center text-[12px] text-(--t3) hover:text-(--t2)" @click="prev">
            {{ t('common.back') }}
          </button>
        </div>
      </transition>
    </div>
  </div>
</template>
