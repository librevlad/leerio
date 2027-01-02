<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api'
import {
  formatLength,
  formatSizeMB,
  formatTime,
  formatRemaining as _formatRemaining,
  titleInitial,
} from '../utils/format'
import type { Book, BookDetails, BookStatusValue } from '../types'
import BookActions from '../components/book/BookActions.vue'
import BookChapters from '../components/book/BookChapters.vue'
import BookDownload from '../components/book/BookDownload.vue'
import BookRecords from '../components/book/BookRecords.vue'
import {
  IconArrowLeft,
  IconEdit,
  IconBookmark,
  IconPlay,
  IconPause,
  IconMusic,
  IconCloud,
  IconSmartphone,
} from '../components/shared/icons'
import ProgressBar from '../components/shared/ProgressBar.vue'
import EditBookDialog from '../components/book/EditBookDialog.vue'
import { usePlayer, formerPosition, resumePosition, takeRemotePosition } from '../composables/usePlayer'
import { useDownloads } from '../composables/useDownloads'
import { useNetwork } from '../composables/useNetwork'
import { useAuth } from '../composables/useAuth'
import { useCloudCopies } from '../composables/useCloudCopies'
import { useCategories } from '../composables/useCategories'
import { isCatalogBook, isFolderBook, isServerBook, useLocalData } from '../composables/useLocalData'
import { recordsChanged, useRecords } from '../composables/useRecords'
import { openBook } from '../composables/useServerNumbers'
import { useDeleteBook } from '../composables/useDeleteBook'
import { useBookStatus } from '../composables/useBookStatus'
import { useToast } from '../composables/useToast'
import { useUserBooks } from '../composables/useUserBooks'
import { useFileScanner } from '../composables/useFileScanner'
import { chapterOrder, saveErrorText, useLocalBooks, type LocalBookChanges } from '../composables/useLocalBooks'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { ApiError } from '../utils/apiError'
import { bookCover, coverChanged } from '../utils/bookCover'
import { isAbsentBook, isUploadedBook } from '../utils/bookNumbers'
import { deviceBook } from '../utils/deviceBook'
import { errorText } from '../utils/errorText'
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
const { saidByBar } = useNetwork()
const { gradient: catGradient, label: categoryLabel } = useCategories()
const local = useLocalData()
const { withStatus, saveStatus } = useBookStatus()
const toast = useToast()
const { deleteBook: deleteOwnBook } = useDeleteBook()
const { getFsBook, linkToCloud, markSent, setEdition, editFsBook } = useFileScanner()
const { getLocalBook, editLocalBook } = useLocalBooks()
const { editBook: editUploaded } = useUserBooks()

const isFsBook = computed(() => !!book.value?.id?.startsWith('fs:'))
const isLbBook = computed(() => !!book.value?.id?.startsWith('lb:'))

const { userBooks, loaded: copiesKnown } = useUserBooks()
const { copies, loadCopies } = useCloudCopies()
const inCloud = computed(() => !!book.value && copies.value.has(book.value.id))
const wasSent = computed(() => {
  const meta = isFsBook.value ? getFsBook(book.value!.id) : undefined
  return !!(meta?.cloudId || meta?.synced)
})
// Only the server knows whether the copy is still there
watch(
  () => isLoggedIn.value && wasSent.value && book.value!.id,
  (id) => {
    if (id && !cloudUploading.value) void loadCopies()
  },
)

const isPremium = computed(() => user.value?.plan === 'premium')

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
  if (pos.finished) return t('player.startOver')
  const total = book.value?.mp3_count
  return total ? `${t('book.continue')} · ${t('player.trackN', { n: pos.trackIndex + 1, total })}` : t('book.continue')
})

/** The place that gave way to another one */
const formerLabel = computed(() => {
  const former = book.value && formerPosition(book.value.id)
  if (!former) return ''
  const chapter = t('player.trackN', { n: former.trackIndex + 1, total: book.value!.mp3_count })
  return `${t('player.goBack')} · ${chapter} · ${formatTime(former.seekPos)}`
})

// Listened to the end while the page is open: the player has marked it, the page follows
watch(
  () => isCurrentBook.value && !!resumeAt.value?.finished,
  (finished) => {
    if (finished) onStatusChanged('done')
  },
)

// The catalog knows how far the book was when the page was opened: in the player it goes on, or starts over
watch(
  () => {
    const { id, book_status } = book.value ?? {}
    const isHeard = isCurrentBook.value && !player.isLoading.value && player.lengthKnown.value && book_status !== 'done'
    return id && isHeard && isLoggedIn.value && isCatalogBook(id) ? Math.round(player.overallProgress.value) : undefined
  },
  (progress) => {
    if (book.value && progress !== undefined) book.value = { ...book.value, progress }
  },
)

// The player takes "finished" off a book that is started over
watch(useRecords().version, async () => {
  if (!book.value) return
  const [shown] = await withStatus([book.value])
  if (shown && shown.id === book.value?.id) onStatusChanged(shown.book_status)
})

const deviceCover = ref('')
const coverSrc = computed(() => {
  if (!book.value) return ''
  const id = book.value.id
  if (id.startsWith('lb:') || id.startsWith('fs:')) return deviceCover.value
  return bookCover(book.value)
})

const isUserBook = computed(() => !!book.value && isUploadedBook(book.value.id))
const isOwned = computed(() => !!book.value?.is_owned)
const canAdd = computed(
  () => isLoggedIn.value && !!book.value && isCatalogBook(book.value.id) && !book.value.book_status && !isOwned.value,
)
const canDownload = computed(() => dl.isNative.value && !!book.value?.mp3_count && isServerBook(book.value.id))
const isOwn = computed(() => isOwned.value || isUserBook.value || isLbBook.value || isFsBook.value)

let loadGeneration = 0
async function loadBook() {
  const gen = ++loadGeneration
  loading.value = true
  coverError.value = false

  const id = route.params.id as string

  try {
    let found: Book
    if (isServerBook(id)) {
      found = await fetchBook(id)
      deviceCover.value = ''
    } else {
      const meta = getLocalBook(id) ?? getFsBook(id)
      if (!meta) {
        toast.error(t('book.fsNotFound'))
        router.push('/my-library')
        return
      }
      found = deviceBook(meta)
      deviceCover.value = meta.coverDataUrl ?? ''
      if (isFolderBook(id) && isLoggedIn.value) takeRemotePosition(id).catch(() => {})
    }
    const [shown] = await withStatus([found])
    if (gen !== loadGeneration || !shown) return
    book.value = shown
    document.title = `${shown.title} — Leerio`
  } catch (e) {
    if (gen !== loadGeneration) return
    if (!saidByBar()) toast.error(errorText(e))
    router.replace('/library')
  } finally {
    if (gen === loadGeneration) loading.value = false
  }
}

/** The book from the server; without a connection, as it was when last seen */
async function fetchBook(id: string): Promise<Book> {
  if (isAbsentBook(id)) return (await local.getSeenBook(id)) ?? Promise.reject(new ApiError(404, id))
  try {
    const fresh = await openBook(id)
    if (isLoggedIn.value) takeRemotePosition(id).catch(() => {})
    return fresh
  } catch (e) {
    const seen =
      e instanceof ApiError && e.status < 500 ? undefined : await local.getSeenBook(id).catch(() => undefined)
    if (!seen) throw e
    return seen
  }
}

function onStatusChanged(status: BookStatusValue | undefined) {
  if (book.value) book.value = { ...book.value, book_status: status }
}

async function addToLibrary() {
  if (!book.value) return
  try {
    await saveStatus(book.value.id, 'want_to_read')
    onStatusChanged('want_to_read')
  } catch (e) {
    toast.error(errorText(e))
  }
}

async function deleteBook() {
  if (!book.value || !(await deleteOwnBook(book.value))) return
  showEdit.value = false
  router.replace('/my-library')
}

const showEdit = ref(false)
const savingEdit = ref(false)
/** The list of chapters is read again after their order was changed */
const chaptersVersion = ref(0)

/** Resolves to what else the page shows of the book now */
async function saveUploaded(id: string, details: BookDetails, changes: LocalBookChanges): Promise<Partial<Book>> {
  const { coverDataUrl } = changes
  const tracks = await editUploaded(id, details, changes)
  const hasCover = coverDataUrl === undefined ? undefined : !!coverDataUrl
  if (hasCover !== undefined) coverChanged(id)
  if (tracks) await player.followChapters(id, tracks)
  await dl.changeBook(id, details.title, details.author, hasCover)
  return { ...(tracks && { mp3_count: tracks.length }), ...(hasCover !== undefined && { has_cover: hasCover }) }
}

async function saveEdit(title: string, author: string, changes: LocalBookChanges) {
  const current = book.value
  if (!current || savingEdit.value) return
  const id = current.id
  savingEdit.value = true
  try {
    const order = changes.chapters && chapterOrder(changes.chapters)
    // The chapter that plays is removed: there is nothing left to go on with
    const playsRemoved = order && isCurrentBook.value && !order.includes(player.currentTrackIndex.value)
    // Of a book of the server it still plays if that is not saved
    if (playsRemoved && !isUploadedBook(id)) player.closePlayer()
    const next: BookDetails & Partial<Book> = { title, author, reader: changes.reader ?? current.reader }
    if (id.startsWith('fs:')) editFsBook(id, title, author, changes)
    else if (id.startsWith('lb:')) await editLocalBook(id, title, author, changes)
    else if (isUploadedBook(id)) Object.assign(next, await saveUploaded(id, { ...next }, changes))
    else await api.updateOwnedBook(id, next)
    player.renameBook(id, title, author)
    const tracks = order && (getLocalBook(id) ?? getFsBook(id))?.tracks
    if (tracks) {
      player.reorderTracks(id, order, tracks)
      next.mp3_count = tracks.length
      recordsChanged()
    }
    // The page went on to another book meanwhile
    if (book.value?.id !== id) return
    book.value = { ...current, ...next }
    document.title = `${title} — Leerio`
    if (changes.coverDataUrl !== undefined) {
      deviceCover.value = changes.coverDataUrl
      coverError.value = false
    }
    if (order) chaptersVersion.value++
    showEdit.value = false
  } catch (e) {
    toast.error(isServerBook(id) ? errorText(e, 'editBook') : saveErrorText(e, t, 'book.editError'))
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
  void markListening()
  void player.loadBook(book.value)
}

/** A finished one stays so while a part of it is listened to again */
async function markListening() {
  const { id, book_status } = book.value!
  if (book_status === 'reading' || book_status === 'done') return
  try {
    await saveStatus(id, 'reading')
    if (book.value?.id === id) onStatusChanged('reading')
  } catch {
    /* the book plays all the same */
  }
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

    markSent(fsBook.id)
    const copy = await api.cloudSyncBook(formData)
    userBooks.value = [...userBooks.value, copy]
    linkToCloud(fsBook.id, copy.id)
    cloudProgress.value = 100
    toast.success(t('book.cloudUploadDone'))
  } catch (e) {
    // The server may have the book all the same
    if (!(e instanceof ApiError)) await loadCopies()
    if (!copies.value.has(fsBook.id)) toast.error(t('book.cloudUploadFailed'))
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
        <span class="font-medium">{{ book?.category ? categoryLabel(book.category) : t('book.back') }}</span>
      </button>
      <button
        v-if="isOwn && !loading"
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
        :reader="isServerBook(book.id) ? (book.reader ?? '') : undefined"
        :cover="coverError ? '' : coverSrc"
        :busy="savingEdit"
        @close="showEdit = false"
        @save="saveEdit"
        @remove="deleteBook"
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
              <p v-if="book.reader && book.reader !== book.author" class="mt-1 text-[12px] text-(--t3)">
                {{ t('book.readBy', { name: book.reader }) }}
              </p>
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
              <span v-if="book.duration_hours && book.progress < 100" class="text-(--t3)">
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
            v-if="formerLabel"
            class="btn btn-ghost mt-2 min-h-11 w-full justify-center"
            data-testid="former-place"
            @click="player.returnToFormer(book)"
          >
            {{ formerLabel }}
          </button>

          <button
            v-if="isFsBook && isLoggedIn"
            class="btn btn-ghost mt-2 w-full justify-center"
            :disabled="identifying"
            @click="enableEditionSync"
          >
            {{ identifying ? t('book.editionWorking') : t('book.editionSync') }}
          </button>

          <div v-if="canDownload || canAdd" class="mt-2 flex flex-wrap gap-2">
            <BookDownload v-if="canDownload" :book="book" />
            <button
              v-if="canAdd"
              class="btn btn-ghost min-h-11 grow justify-center whitespace-nowrap"
              @click="addToLibrary"
            >
              <IconBookmark :size="16" />
              {{ t('book.addToLibrary') }}
            </button>
          </div>

          <!-- Cloud upload: needs an account on the server — no dead button for guests/offline -->
          <div v-if="isFsBook && isLoggedIn" class="mt-3 space-y-2">
            <div
              v-if="inCloud"
              class="inline-flex items-center gap-1.5 rounded-md bg-white/[0.06] px-2.5 py-1 text-[11px] text-(--t3)"
            >
              <IconSmartphone :size="12" />
              {{ t('book.inCloud') }}
            </div>

            <button
              v-else-if="isPremium && (copiesKnown || !wasSent)"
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
          </div>

          <!-- Meta (desktop) -->
          <div class="mt-4 hidden space-y-2 border-t border-white/[0.04] pt-4 text-[12px] text-(--t3) lg:block">
            <p v-if="book.duration_hours">{{ formatLength(book.duration_hours * 3600, t) }}</p>
            <p v-if="book.mp3_count">{{ t('book.tracks', book.mp3_count) }}</p>
            <p v-if="book.size_mb">{{ formatSizeMB(book.size_mb, t) }}</p>
          </div>
        </div>

        <!-- Main content -->
        <div class="min-w-0 flex-1">
          <BookActions
            class="mb-4"
            :book-id="book.id"
            :book-status="book.book_status"
            @status-changed="onStatusChanged"
          />

          <BookRecords class="mb-4" :book="book" />

          <!-- Chapters -->
          <BookChapters
            v-if="book.mp3_count && book.mp3_count > 0"
            :key="chaptersVersion"
            :book="book"
            @listen="markListening"
          />

          <!-- Description -->
          <div class="mt-6">
            <div v-if="book.description" class="text-[13px] leading-relaxed text-(--t2)">
              {{ book.description }}
            </div>

            <!-- Meta (mobile only) -->
            <div class="mt-4 flex gap-3 text-[12px] text-(--t3) lg:hidden">
              <span v-if="book.duration_hours">{{ formatLength(book.duration_hours * 3600, t) }}</span>
              <span v-if="book.mp3_count">{{ t('book.tracks', book.mp3_count) }}</span>
              <span v-if="book.size_mb">{{ formatSizeMB(book.size_mb, t) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
