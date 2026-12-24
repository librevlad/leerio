<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api, coverUrl } from '../api'
import { formatSizeMB, formatRemaining as _formatRemaining, titleInitial } from '../utils/format'
import type { Book } from '../types'
import BookActions from '../components/book/BookActions.vue'
import BookChapters from '../components/book/BookChapters.vue'
import {
  IconArrowLeft,
  IconDownload,
  IconEdit,
  IconTrash,
  IconCheck,
  IconX,
  IconBookmark,
  IconPlay,
  IconPause,
  IconMusic,
  IconCloud,
  IconSmartphone,
} from '../components/shared/icons'
import ProgressBar from '../components/shared/ProgressBar.vue'
import EditBookDialog from '../components/book/EditBookDialog.vue'
import PaywallModal from '../components/shared/PaywallModal.vue'
import { usePlayer, resumePosition } from '../composables/usePlayer'
import { useDownloads } from '../composables/useDownloads'
import { useAuth } from '../composables/useAuth'
import { useCategories } from '../composables/useCategories'
import { useLocalData } from '../composables/useLocalData'
import { useToast } from '../composables/useToast'
import { useFileScanner } from '../composables/useFileScanner'
import { saveErrorText, useLocalBooks, type LocalBookChanges } from '../composables/useLocalBooks'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { identifyEdition } from '../utils/audioEdition'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const book = ref<Book | null>(null)
const loading = ref(true)
const coverError = ref(false)

const player = usePlayer()
const dl = useDownloads()
const { isLoggedIn, user } = useAuth()
const { gradient: catGradient } = useCategories()
const local = useLocalData()
const toast = useToast()
const { getFsBook, markSynced, setEdition, editFsBook } = useFileScanner()
const { getLocalBook, editLocalBook } = useLocalBooks()

const isFsBook = computed(() => !!book.value?.id?.startsWith('fs:'))
const isLbBook = computed(() => !!book.value?.id?.startsWith('lb:'))

const isSynced = computed(() => {
  const id = book.value?.id
  if (!id?.startsWith('fs:')) return false
  return getFsBook(id)?.synced ?? false
})

const isPremium = computed(() => user.value?.plan === 'premium')

const showPaywall = ref(false)
const cloudUploading = ref(false)
const cloudProgress = ref(0)
const identifying = ref(false)

const isCurrentBook = computed(() => player.currentBook.value?.id === book.value?.id)
const isPlaying = computed(() => player.isPlaying.value)

// Main button says where listening resumes: "Продолжить · Трек 3 из 22"
const resumeAt = computed(() => (book.value ? resumePosition(book.value.id) : null))
const playLabel = computed(() => {
  if (isCurrentBook.value && isPlaying.value) return t('player.pause')
  const pos = resumeAt.value
  if (!pos) return t('book.listen')
  const total = book.value?.mp3_count
  return total ? `${t('book.continue')} · ${t('player.trackN', { n: pos.trackIndex + 1, total })}` : t('book.continue')
})

const isDownloaded = computed(() => (book.value ? dl.isBookDownloaded(book.value.id) : false))
const isDownloading = computed(() => (book.value ? dl.isBookDownloading(book.value.id) : false))
const dlProgress = computed(() => (book.value ? dl.bookDownloadProgress(book.value.id) : null))
const dlPercent = computed(() => {
  const p = dlProgress.value
  if (!p || p.bytesTotal === 0) return 0
  return Math.round((p.bytesDownloaded / p.bytesTotal) * 100)
})

const deviceCover = ref('')
const coverSrc = computed(() => {
  if (!book.value) return ''
  const id = book.value.id
  if (id.startsWith('lb:') || id.startsWith('fs:')) return deviceCover.value
  if (id.startsWith('ub:')) return ''
  return book.value.has_cover ? coverUrl(id) : ''
})

const isUserBook = computed(() => !!book.value?.id?.startsWith('ub:'))
const isOwned = computed(() => !!book.value?.is_owned)
const isInLibrary = computed(() => !!book.value?.book_status || isOwned.value || isUserBook.value || isLbBook.value)
const canDelete = computed(() => isOwned.value || isUserBook.value || isLbBook.value)
const canEdit = computed(() => canDelete.value || isFsBook.value)

async function startDownload() {
  if (!book.value) return
  const res = await api.getBookTracks(book.value.id)
  dl.downloadBook(book.value, res.tracks)
}
function cancelDl() {
  if (book.value) dl.cancelDownload(book.value.id)
}
async function removeDl() {
  if (book.value) await dl.deleteBook(book.value.id)
}

let loadGeneration = 0
async function loadBook() {
  const gen = ++loadGeneration
  loading.value = true
  coverError.value = false

  const id = route.params.id as string

  // Local book (IndexedDB, e.g. YouTube import) — no API call
  if (id.startsWith('lb:')) {
    const lbMeta = getLocalBook(id)
    if (!lbMeta) {
      toast.error(t('book.fsNotFound'))
      router.push('/my-library')
      return
    }
    book.value = {
      id: lbMeta.id,
      title: lbMeta.title,
      author: lbMeta.author,
      folder: '',
      category: '',
      reader: '',
      path: '',
      progress: 0,
      tags: [],
      note: '',
      mp3_count: lbMeta.tracks.length,
    }
    deviceCover.value = lbMeta.coverDataUrl || ''
    document.title = `${lbMeta.title} — Leerio`
    loading.value = false
    return
  }

  // Filesystem book — load from local scanner storage, no API call
  if (id.startsWith('fs:')) {
    const fsMeta = getFsBook(id)
    if (!fsMeta) {
      toast.error(t('book.fsNotFound'))
      router.push('/library')
      return
    }
    book.value = {
      id: fsMeta.id,
      title: fsMeta.title,
      author: fsMeta.author,
      folder: fsMeta.folderPath,
      category: '',
      reader: '',
      path: '',
      progress: 0,
      tags: [],
      note: '',
      mp3_count: fsMeta.tracks.length,
    }
    deviceCover.value = fsMeta.coverDataUrl || ''
    document.title = `${fsMeta.title} — Leerio`
    loading.value = false
    return
  }

  try {
    const result = await api.getBook(id)
    if (gen !== loadGeneration) return
    book.value = result
    if (book.value) document.title = `${book.value.title} — Leerio`
  } catch {
    if (gen !== loadGeneration) return
    router.push('/library')
  } finally {
    if (gen === loadGeneration) loading.value = false
  }
}

async function addToLibrary() {
  if (!book.value) return
  if (!isLoggedIn.value) {
    toast.info(t('book.loginToListen'))
    return router.push('/login')
  }
  try {
    local.setBookStatus(book.value.id, 'want_to_read').catch(() => {})
    await api.setBookStatus(book.value.id, 'want_to_read')
    book.value.book_status = 'want_to_read'
  } catch {
    toast.error(t('common.error'))
  }
}

async function deleteBook() {
  if (!book.value || !confirm(t('book.confirmDelete'))) return
  try {
    const id = book.value.id
    if (id.startsWith('lb:')) {
      const { removeLocalBook } = useLocalBooks()
      await removeLocalBook(id)
    } else if (id.startsWith('ub:')) {
      const slug = id.split(':').slice(2).join(':')
      await api.deleteUserBook(slug)
    } else {
      await api.deleteOwnedBook(id)
    }
    toast.success(t('book.deleted'))
    router.push('/my-library')
  } catch {
    toast.error(t('common.error'))
  }
}

const showEdit = ref(false)
const savingEdit = ref(false)
/** The list of chapters is read again after their order was changed */
const chaptersVersion = ref(0)

async function saveEdit(title: string, author: string, changes: LocalBookChanges) {
  const current = book.value
  if (!current || savingEdit.value) return
  const id = current.id
  savingEdit.value = true
  try {
    if (id.startsWith('fs:')) editFsBook(id, title, author, changes.coverDataUrl)
    else if (id.startsWith('lb:')) await editLocalBook(id, title, author, changes)
    else if (id.startsWith('ub:')) await api.updateUserBook(id.split(':').slice(2).join(':'), title, author)
    else await api.updateOwnedBook(id, title, author)
    book.value = { ...current, title, author }
    document.title = `${title} — Leerio`
    player.renameBook(id, title, author)
    if (changes.coverDataUrl !== undefined) {
      deviceCover.value = changes.coverDataUrl
      coverError.value = false
    }
    if (changes.order) {
      player.reorderTracks(id, changes.order)
      chaptersVersion.value++
    }
    showEdit.value = false
  } catch (e) {
    toast.error(saveErrorText(e, t, 'book.editError'))
  } finally {
    savingEdit.value = false
  }
}

async function startListening() {
  if (!book.value) return
  // This book is already in the player — the button is play/pause, not "load again"
  if (isCurrentBook.value) {
    player.togglePlay()
    return
  }
  // User books (ub:) require login; catalog + local books work for guests
  if (!isLoggedIn.value && book.value.id.startsWith('ub:')) {
    toast.info(t('book.loginToListen'))
    return router.push('/login')
  }
  player.loadBook(book.value)
  if (
    isLoggedIn.value &&
    !isFsBook.value &&
    !isLbBook.value &&
    (!book.value.book_status || book.value.book_status === 'want_to_read')
  ) {
    try {
      local.setBookStatus(book.value.id, 'reading').catch(() => {})
      await api.setBookStatus(book.value.id, 'reading')
      book.value.book_status = 'reading'
    } catch {
      toast.error(t('common.error'))
    }
  }
}

function formatDuration(hours: number | undefined): string {
  if (!hours) return ''
  const h = Math.floor(hours)
  const m = Math.round((hours - h) * 60)
  return h > 0 ? `${h}${t('common.unitH')} ${m}${t('common.unitM')}` : `${m} ${t('common.unitMin')}`
}

function formatRemaining(totalHours: number, progress: number): string {
  return _formatRemaining(totalHours, progress, t)
}

async function enableEditionSync() {
  const id = book.value?.id
  if (!id || identifying.value) return
  const meta = getFsBook(id)
  if (!meta) return
  if (player.currentBook.value?.id === id) {
    toast.info(t('book.editionClosePlayer'))
    return
  }
  identifying.value = true
  try {
    const edition = await identifyEdition(meta)
    setEdition(id, edition)
    toast.success(t('book.editionReady'))
  } catch {
    toast.error(t('book.editionFailed'))
  } finally {
    identifying.value = false
  }
}

async function cloudUpload() {
  if (!isPremium.value) {
    showPaywall.value = true
    return
  }
  if (!book.value || cloudUploading.value) return

  const fsBook = getFsBook(book.value.id)
  if (!fsBook) return

  // Warn if total size is very large
  if (fsBook.sizeBytes > 200_000_000) {
    if (!confirm(t('book.cloudUploadLarge'))) return
  }

  cloudUploading.value = true
  cloudProgress.value = 0

  try {
    const formData = new FormData()
    formData.append('title', fsBook.title)
    formData.append('author', fsBook.author)

    for (let i = 0; i < fsBook.tracks.length; i++) {
      const track = fsBook.tracks[i]!
      const result = await Filesystem.readFile({
        path: track.path,
        directory: Directory.ExternalStorage,
      })
      const blob =
        typeof result.data === 'string'
          ? new Blob([Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))])
          : new Blob([result.data])
      formData.append('files', new File([blob], track.filename, { type: 'audio/mpeg' }))
      cloudProgress.value = Math.round(((i + 1) / fsBook.tracks.length) * 50)
    }

    await api.cloudSyncBook(formData)
    markSynced(book.value.id)
    cloudProgress.value = 100
    toast.success(t('book.cloudUploadDone'))
  } catch {
    toast.error(t('book.cloudUploadFailed'))
  } finally {
    cloudUploading.value = false
  }
}

onMounted(loadBook)
watch(() => route.params.id, loadBook)
</script>

<template>
  <div>
    <!-- Back -->
    <div class="mb-4 flex items-center lg:mb-6">
      <button
        class="-ml-3 flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border-0 bg-transparent px-3 py-2.5 text-[13px] text-(--t3) transition-all hover:bg-white/5 hover:text-(--t1)"
        @click="router.back()"
      >
        <IconArrowLeft :size="15" />
        <span class="font-medium">{{ book?.category || t('book.back') }}</span>
      </button>
      <button
        v-if="canEdit && !loading"
        class="ml-auto flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border-0 bg-transparent px-3 py-2.5 text-[13px] font-medium text-(--t3) transition-all hover:bg-white/5 hover:text-(--t1)"
        data-testid="edit-book"
        @click="showEdit = true"
      >
        <IconEdit :size="15" />
        {{ t('book.edit') }}
      </button>
    </div>

    <!-- Skeleton -->
    <div v-if="loading">
      <div class="flex gap-5">
        <div class="skeleton h-[120px] w-[120px] rounded-2xl lg:h-[200px] lg:w-[200px]" />
        <div class="flex-1 space-y-3">
          <div class="skeleton h-6 w-3/4" />
          <div class="skeleton h-4 w-1/2" />
          <div class="skeleton h-12 w-full rounded-xl" />
        </div>
      </div>
    </div>

    <div v-else-if="book" class="fade-in">
      <EditBookDialog
        :open="showEdit"
        :book-id="book.id"
        :title="book.title"
        :author="book.author"
        :busy="savingEdit"
        @close="showEdit = false"
        @save="saveEdit"
      />
      <!-- Desktop: sidebar layout / Mobile: stacked -->
      <div class="flex flex-col gap-5 lg:flex-row lg:gap-8">
        <!-- Sidebar (desktop: sticky, mobile: top section) -->
        <div class="lg:sticky lg:top-8 lg:w-[260px] lg:shrink-0 lg:self-start">
          <!-- Mobile: horizontal layout -->
          <div class="flex gap-4 lg:flex-col lg:gap-0">
            <!-- Cover -->
            <router-link
              :to="`/book/${book.id}`"
              class="relative h-[120px] w-[120px] shrink-0 overflow-hidden rounded-2xl shadow-lg lg:mx-auto lg:h-[200px] lg:w-[200px]"
              style="box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4)"
            >
              <img
                v-if="coverSrc && !coverError"
                :src="coverSrc"
                :alt="book.title"
                class="h-full w-full object-cover"
                @error="coverError = true"
              />
              <div
                v-else-if="book.category"
                class="flex h-full w-full items-center justify-center"
                :style="{ background: catGradient(book.category) }"
              >
                <IconMusic :size="32" class="text-white/40 lg:!h-12 lg:!w-12" />
              </div>
              <!-- Device / local books have no category: same letter tile as in the library -->
              <div
                v-else
                class="flex h-full w-full items-center justify-center bg-(--accent-soft) text-[44px] font-bold text-(--accent)"
              >
                {{ titleInitial(book.title) }}
              </div>
            </router-link>

            <!-- Mobile: info next to cover -->
            <div class="flex min-w-0 flex-1 flex-col justify-center lg:mt-4 lg:text-center">
              <h1 class="font-display line-clamp-3 text-[18px] leading-tight font-bold text-(--t1) lg:text-[20px]">
                {{ book.title }}
              </h1>
              <p class="mt-1 text-[13px] text-(--t3)">{{ book.author }}</p>
            </div>
          </div>

          <!-- Progress card -->
          <div
            v-if="book.progress > 0"
            class="mt-4 rounded-xl px-4 py-3"
            style="background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.04)"
          >
            <div class="flex items-center justify-between text-[12px]">
              <span class="font-semibold text-(--t1)">{{ book.progress }}%</span>
              <span v-if="book.duration_hours" class="text-(--t3)">
                {{ formatRemaining(book.duration_hours, book.progress) }} {{ t('common.remaining') }}
              </span>
            </div>
            <div class="mt-2">
              <ProgressBar :percent="book.progress" height="h-1" />
            </div>
          </div>

          <!-- Play button -->
          <button
            class="btn btn-primary mt-3 w-full justify-center gap-2 rounded-xl py-3 text-[14px] font-bold"
            @click="startListening"
          >
            <component :is="isCurrentBook && isPlaying ? IconPause : IconPlay" :size="16" />
            {{ playLabel }}
          </button>

          <button
            v-if="isFsBook && isLoggedIn"
            class="btn btn-ghost mt-2 w-full justify-center"
            :disabled="identifying"
            @click="enableEditionSync"
          >
            {{ identifying ? t('book.editionWorking') : t('book.editionSync') }}
          </button>

          <!-- Actions (desktop only, below play) -->
          <div class="mt-3 hidden flex-col gap-2 lg:flex">
            <!-- Add to library -->
            <button
              v-if="isLoggedIn && !isInLibrary"
              class="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 px-3 py-2 text-[12px] text-(--t2) transition-colors hover:bg-white/5"
              style="background: rgba(255, 255, 255, 0.03)"
              @click="addToLibrary"
            >
              <IconBookmark :size="14" />
              {{ t('book.addToLibrary') }}
            </button>

            <!-- Delete book (owned catalog or uploaded) -->
            <button
              v-if="canDelete"
              class="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 px-3 py-2 text-[12px] text-red-400 transition-colors hover:bg-red-500/10"
              style="background: rgba(255, 255, 255, 0.03)"
              @click="deleteBook"
            >
              <IconTrash :size="14" />
              {{ t('book.delete') }}
            </button>

            <!-- Download (native) -->
            <template v-if="dl.isNative.value && book.mp3_count && book.mp3_count > 0">
              <button
                v-if="!isDownloaded && !isDownloading"
                v-ripple
                class="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 px-3 py-2 text-[12px] text-(--t2) transition-colors hover:bg-white/5"
                style="background: rgba(255, 255, 255, 0.03)"
                @click="startDownload"
              >
                <IconDownload :size="14" />
                {{ t('book.download') }}
              </button>
              <div v-else-if="isDownloading" class="px-3 py-2">
                <ProgressBar :percent="dlPercent" height="h-1" />
                <div class="mt-1 flex items-center justify-between text-[11px] text-(--t3)">
                  <span>{{ dlPercent }}%</span>
                  <button
                    class="cursor-pointer border-0 bg-transparent text-(--t3) hover:text-red-400"
                    @click="cancelDl"
                  >
                    <IconX :size="12" />
                  </button>
                </div>
              </div>
              <div v-else class="flex items-center gap-2 px-3 py-2 text-[12px] text-emerald-400">
                <IconCheck :size="14" />
                {{ t('book.downloaded') }}
                <button
                  class="ml-auto cursor-pointer border-0 bg-transparent text-(--t3) hover:text-red-400"
                  @click="removeDl"
                >
                  <IconTrash :size="12" />
                </button>
              </div>
            </template>
          </div>

          <!-- Cloud upload: needs an account on the server — no dead button for guests/offline -->
          <div v-if="isFsBook && isLoggedIn" class="mt-3 space-y-2">
            <div
              v-if="isSynced"
              class="inline-flex items-center gap-1.5 rounded-md bg-white/[0.06] px-2.5 py-1 text-[11px] text-(--t3)"
            >
              <IconSmartphone :size="12" />
              {{ t('book.inCloud') }}
            </div>

            <button
              v-if="!isSynced"
              v-ripple
              class="flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.05] px-4 py-3 text-[13px] font-semibold text-(--t1)"
              :disabled="cloudUploading"
              @click="cloudUpload"
            >
              <template v-if="cloudUploading">
                <div class="h-4 w-4 animate-spin rounded-full border-2 border-(--accent) border-t-transparent" />
                {{ cloudProgress }}%
              </template>
              <template v-else>
                <IconCloud :size="16" />
                {{ t('book.uploadToCloud') }}
              </template>
            </button>
            <p v-if="!isSynced" class="text-center text-[10px] text-(--t3)">
              {{ t('book.cloudHint') }}
            </p>
          </div>

          <PaywallModal :open="showPaywall" @close="showPaywall = false" />

          <!-- Meta (desktop) -->
          <div class="mt-4 hidden space-y-2 border-t border-white/[0.04] pt-4 text-[12px] text-(--t3) lg:block">
            <p v-if="book.duration_hours">{{ formatDuration(book.duration_hours) }}</p>
            <p v-if="book.mp3_count">{{ t('book.tracks', book.mp3_count) }}</p>
            <p v-if="book.size_mb">{{ formatSizeMB(book.size_mb, t) }}</p>
          </div>
        </div>

        <!-- Main content -->
        <div class="min-w-0 flex-1">
          <!-- Mobile: status pills + add to library -->
          <div class="mb-4 lg:hidden">
            <div class="flex flex-wrap items-center gap-2">
              <BookActions :book-id="book.id" :book-status="book.book_status" @status-changed="loadBook" />
            </div>
          </div>

          <!-- Chapters -->
          <BookChapters v-if="book.mp3_count && book.mp3_count > 0" :key="chaptersVersion" :book="book" />

          <!-- Description -->
          <div class="mt-6">
            <div v-if="book.description" class="text-[13px] leading-relaxed text-(--t2)">
              {{ book.description }}
            </div>

            <!-- Meta (mobile only) -->
            <div class="mt-4 flex gap-3 text-[12px] text-(--t3) lg:hidden">
              <span v-if="book.duration_hours">{{ formatDuration(book.duration_hours) }}</span>
              <span v-if="book.mp3_count">{{ t('book.tracks', book.mp3_count) }}</span>
              <span v-if="book.size_mb">{{ formatSizeMB(book.size_mb, t) }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Desktop: status pills (below sidebar+content grid) -->
      <div v-if="isLoggedIn" class="mt-5 hidden lg:block">
        <BookActions :book-id="book.id" :book-status="book.book_status" @status-changed="loadBook" />
      </div>
    </div>
  </div>
</template>
