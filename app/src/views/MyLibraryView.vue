<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Capacitor } from '@capacitor/core'
import { useAuth } from '@/composables/useAuth'
import { useCloud } from '@/composables/useCloud'
import { useCloudCopies } from '@/composables/useCloudCopies'
import { useUserBooks } from '@/composables/useUserBooks'
import { useLocalBooks } from '@/composables/useLocalBooks'
import { useDownloads } from '@/composables/useDownloads'
import { useFileScanner } from '@/composables/useFileScanner'
import { useToast } from '@/composables/useToast'
import { usePlayer, resumePosition } from '@/composables/usePlayer'
import { useBooks } from '@/composables/useBooks'
import { useDeleteBook } from '@/composables/useDeleteBook'
import { useKnownBooks } from '@/composables/useKnownBooks'
import { isCatalogBook, useLocalData } from '@/composables/useLocalData'
import { useNetwork } from '@/composables/useNetwork'
import { useRecords } from '@/composables/useRecords'
import { api } from '@/api'
import { STORAGE } from '@/constants/storage'
import { serverBookCover } from '@/utils/bookCover'
import { isAbsentBook } from '@/utils/bookNumbers'
import { ApiError } from '@/utils/apiError'
import { coverFile } from '@/utils/cover'
import { errorText } from '@/utils/errorText'
import { titleInitial } from '@/utils/format'
import { compareNames, matchesQuery } from '@/utils/search'
import {
  IconTrash,
  IconMicrophone,
  IconFolder,
  IconPlus,
  IconUpload,
  IconWifiOff,
  IconX,
} from '@/components/shared/icons'
import ProgressBar from '@/components/shared/ProgressBar.vue'
import FilterChips from '@/components/shared/FilterChips.vue'
import SearchInput from '@/components/shared/SearchInput.vue'
import AddBookFab from '@/components/library/AddBookFab.vue'
import StatusBadge from '@/components/shared/StatusBadge.vue'
import PaywallModal from '@/components/shared/PaywallModal.vue'
import EmptyState from '@/components/shared/EmptyState.vue'
import type { TTSJob } from '@/types'

const { t } = useI18n()
const toast = useToast()
const {
  userBooks,
  ttsJobs,
  loading: ubLoading,
  error: userBooksError,
  loaded: copiesKnown,
  loadUserBooks,
  loadTTSJobs,
  pollJob,
} = useUserBooks()
const { books: catalog, loading: catalogLoading, error: catalogError } = useBooks()
const { books: knownBooks, loadSeen, loadCatalog } = useKnownBooks()
const local = useLocalData()
const { onReconnect, saidByBar } = useNetwork()
const { deleteBook, takeOutOfLibrary, removeNarration } = useDeleteBook()
const { localBooks, linkToCloud, markSent, getLocalBook, getLocalAudio } = useLocalBooks()
const downloads = useDownloads()
const { fsBooks, fetchMissingCovers } = useFileScanner()
const scannedBooks = computed(() => Object.values(fsBooks.value))

// Catalog and upload need the server: the APK without it offers what works on the device (as the "+" menu does)
const { serverReachable, isLoggedIn, isGuest } = useAuth()
const serverActions = computed(() => !Capacitor.isNativePlatform() || serverReachable.value)
const cloud = useCloud()

const activeFilter = ref<'all' | Source>('all')
const coverErrors = ref(new Set<string>())
/** Running ones, and failed ones until the listener takes them away */
const jobs = computed(() => ttsJobs.value.filter((job) => job.status !== 'done'))

type Source = 'downloaded' | 'local' | 'uploaded'
interface UnifiedItem {
  id: string
  title: string
  author: string
  /** Where the book lives; none for a book of the catalog that is only listened to */
  sources: Source[]
  coverSrc?: string
  trackCount?: number
  reader?: string
  addedAt?: string
  finished: boolean
}

const { copies: inCloud, loadCopies } = useCloudCopies()

// ── What the listener did with a book ──
const { version, statusesSynced, getBookRecords } = useRecords()
const tagsByBook = ref<Record<string, string[]>>({})
const statuses = ref<Record<string, string>>({})
const progress = ref<Record<string, number>>({})
async function loadMarks() {
  ;[tagsByBook.value, statuses.value, progress.value] = await Promise.all([
    getBookRecords('tags').catch(() => ({})),
    getBookRecords('statuses').catch(() => ({})),
    local.getAllProgress().catch(() => ({})),
  ])
}
watch(version, loadMarks, { immediate: true })
const tagsOf = (id: string) => tagsByBook.value[id] ?? []

const catalogById = computed(() => new Map(catalog.value.map((book) => [book.id, book])))
/** Until the first sync the catalog may know of a status given on another device */
const statusOf = (id: string) =>
  statuses.value[id] ?? (statusesSynced.value ? undefined : catalogById.value.get(id)?.book_status)
const isFinished = (id: string) => statusOf(id) === 'done'

/** A status, a started book or a tag puts a book of the catalog here; "not interested" says the opposite */
function isMine(id: string) {
  const status = statusOf(id)
  if (tagsOf(id).length) return true
  if (status) return status !== 'rejected'
  return Math.max(progress.value[id] ?? 0, catalogById.value.get(id)?.progress ?? 0) > 0
}

/** Books that have a place here, but no name until the catalog comes */
const unnamed = computed(() =>
  [statuses.value, progress.value, tagsByBook.value]
    .flatMap(Object.keys)
    .some((id) => isCatalogBook(id) && isMine(id) && !knownBooks.value.has(id)),
)
const loading = computed(() => ubLoading.value || (catalogLoading.value && unnamed.value))

const allItems = computed<UnifiedItem[]>(() => {
  const result = new Map<string, UnifiedItem>()
  function add(item: Omit<UnifiedItem, 'sources' | 'finished'>, source?: Source) {
    const known = result.get(item.id)
    if (known && source) known.sources.push(source)
    if (!known) result.set(item.id, { ...item, sources: source ? [source] : [], finished: isFinished(item.id) })
  }

  for (const dm of downloads.downloadedBooks.value) {
    add(
      {
        id: dm.bookId,
        title: dm.title ?? dm.bookId,
        author: dm.author ?? '',
        coverSrc: serverBookCover(dm.bookId),
        trackCount: dm.tracks?.length,
        addedAt: dm.downloadedAt,
      },
      'downloaded',
    )
  }
  for (const { id, title, author, coverDataUrl, tracks, addedAt } of localBooks.value) {
    add({ id, title, author, coverSrc: coverDataUrl, trackCount: tracks.length, addedAt }, 'local')
  }
  const onlineCovers = localStorage.getItem(STORAGE.ONLINE_COVERS) === 'true'
  for (const { id, title, author, coverDataUrl, coverUrl, tracks, addedAt } of scannedBooks.value) {
    const coverSrc = coverDataUrl || (onlineCovers ? coverUrl : undefined)
    add({ id, title, author, coverSrc, trackCount: tracks.length, addedAt }, 'local')
  }
  // Uploaded and narrated books, and owned books of the catalog
  for (const { id, title, author, reader, has_cover, mp3_count, created_at } of userBooks.value) {
    const coverSrc = has_cover ? serverBookCover(id) : undefined
    add({ id, title, author, reader, coverSrc, trackCount: mp3_count, addedAt: created_at }, 'uploaded')
  }
  for (const { id, title, author, reader, has_cover, mp3_count } of knownBooks.value.values()) {
    if (!(isCatalogBook(id) || isAbsentBook(id)) || !isMine(id)) continue
    add({ id, title, author, reader, coverSrc: has_cover ? serverBookCover(id) : undefined, trackCount: mp3_count })
  }
  return [...result.values()]
})

/** One row for a book and its copy, which may be downloaded and seen without the server's list */
const ownItems = computed(() => {
  const copies = new Set([...localBooks.value, ...scannedBooks.value].map(({ cloudId }) => cloudId))
  return allItems.value.filter((item) => !copies.has(item.id))
})
const items = computed(() => {
  const source = activeFilter.value
  return source === 'all' ? ownItems.value : allItems.value.filter((item) => item.sources.includes(source))
})

const totalCount = computed(() => ownItems.value.length)

// ── Tags ──
const tags = computed(() => [...new Set(items.value.flatMap((item) => tagsOf(item.id)))].sort(compareNames))
const chosenTag = ref('')
const activeTag = computed(() => (tags.value.includes(chosenTag.value) ? chosenTag.value : ''))

// ── Search and order ──
/** Fewer books than this are all in sight */
const SEARCH_FROM = 6
const search = ref('')
const showSearch = computed(() => totalCount.value >= SEARCH_FROM || !!search.value)

type ListItem = UnifiedItem & { pos: ReturnType<typeof resumePosition> }
const sorts = {
  // Last played first, then started books, then the rest
  recent: (a: ListItem, b: ListItem) => rank(a) - rank(b),
  title: (a: ListItem, b: ListItem) => compareNames(a.title, b.title),
  author: (a: ListItem, b: ListItem) =>
    Number(!a.author) - Number(!b.author) || compareNames(a.author, b.author) || compareNames(a.title, b.title),
  added: (a: ListItem, b: ListItem) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''),
}
type Sort = keyof typeof sorts
const sortLabels: Record<Sort, string> = {
  recent: 'myLibrary.sortRecent',
  title: 'myLibrary.sortTitle',
  author: 'myLibrary.sortAuthor',
  added: 'myLibrary.sortAdded',
}
const savedSort = localStorage.getItem(STORAGE.LIBRARY_SORT) ?? ''
const sort = ref<Sort>(savedSort in sorts ? (savedSort as Sort) : 'recent')
watch(sort, (value) => {
  try {
    localStorage.setItem(STORAGE.LIBRARY_SORT, value)
  } catch {
    /* Full storage: the choice holds until the app is closed. */
  }
})

const player = usePlayer()
const lastPlayedId = (() => {
  try {
    return (JSON.parse(localStorage.getItem(STORAGE.LAST_PLAYED) || '{}') as { id?: string }).id ?? ''
  } catch {
    return ''
  }
})()
const currentId = computed(() => player.currentBook.value?.id ?? lastPlayedId)

const listItems = computed(() =>
  items.value
    .filter((item) => !activeTag.value || tagsOf(item.id).includes(activeTag.value))
    .filter((item) => matchesQuery(search.value, item.title, item.author, item.reader, ...tagsOf(item.id)))
    .map((item) => ({ ...item, pos: resumePosition(item.id) }))
    .sort(sorts[showSearch.value ? sort.value : 'recent']),
)

function rank(item: { id: string; pos: unknown }): number {
  if (item.id === currentId.value) return 0
  return item.pos ? 1 : 2
}

// Filter chips only when the library mixes sources (device-only library needs none)
const visibleFilters = computed(() => {
  const present = filters.filter(({ key }) => key !== 'all' && allItems.value.some((i) => i.sources.includes(key)))
  if (present.length < 2) return []
  return [filters[0]!, ...present].map((f) => ({ key: f.key, label: t(f.labelKey) }))
})

const reload = () => Promise.all([loadCopies(), loadCatalog(), loadSeen().catch(() => {}), loadMarks()])
onReconnect(() => void reload())
/** What the server has of this listener did not come: the books of the device are not all there is */
const serverError = computed(() => (isLoggedIn.value && (userBooksError.value ?? catalogError.value)) || null)
const serverErrorText = computed(() => (!serverError.value || saidByBar() ? undefined : errorText(serverError.value)))

onMounted(async () => {
  await Promise.all([reload(), loadTTSJobs()])

  // Fetch covers in background for scanned books without covers
  fetchMissingCovers()

  for (const job of jobs.value.filter(({ status }) => status === 'processing')) {
    pollJob(job.id, (j: TTSJob) => {
      const idx = ttsJobs.value.findIndex((x: TTSJob) => x.id === j.id)
      if (idx >= 0) ttsJobs.value[idx] = j
      if (j.status === 'done') toast.success(t('myLibrary.ttsComplete', { title: j.title }))
      if (j.status !== 'processing') loadUserBooks()
    })
  }
})

async function handleDelete(item: UnifiedItem) {
  if (item.sources.includes('local') || item.sources.includes('uploaded')) return void (await deleteBook(item))
  if (!item.sources.includes('downloaded')) {
    await takeOutOfLibrary(item)
    return void (await Promise.all([loadCatalog(), loadMarks()]))
  }
  if (!confirm(t('book.removeDownloadConfirm', { title: item.title }))) return
  try {
    await downloads.deleteBook(item.id)
    if (player.currentBook.value?.id === item.id && player.playingOffline.value) player.closePlayer()
  } catch {
    toast.error(t('myLibrary.deleteError'))
  }
}

const filters: { key: 'all' | Source; labelKey: string }[] = [
  { key: 'all', labelKey: 'myLibrary.filterAll' },
  { key: 'downloaded', labelKey: 'myLibrary.filterDownloaded' },
  { key: 'local', labelKey: 'myLibrary.filterLocal' },
  { key: 'uploaded', labelKey: 'myLibrary.filterUploaded' },
]

const uploadingToCloud = ref<string | null>(null)
/** Of a book that was sent only the server knows whether the copy is still there */
function canSend(id: string) {
  if (!serverActions.value || !id.startsWith('lb:') || inCloud.value.has(id)) return false
  const { cloudId, synced } = getLocalBook(id) ?? {}
  return copiesKnown.value || !(cloudId || synced)
}
const showPaywall = ref(false)

async function uploadToCloud(item: UnifiedItem) {
  if (!item.id.startsWith('lb:') || uploadingToCloud.value) return

  const book = getLocalBook(item.id)
  if (!book || !book.tracks.length) {
    toast.error(t('book.fsNotFound'))
    return
  }

  uploadingToCloud.value = item.id

  try {
    const files: File[] = []
    for (const track of book.tracks) {
      const blob = await getLocalAudio(item.id, track.index)
      if (!blob) continue
      files.push(new File([blob], track.filename || `chapter-${track.index + 1}.mp3`, { type: 'audio/mpeg' }))
    }

    if (!files.length) {
      toast.error(t('book.noTracks'))
      return
    }

    if (files.length !== book.tracks.length) {
      toast.error(t('book.cloudUploadFailed'))
      return
    }

    const formData = new FormData()
    formData.append('title', book.title)
    formData.append('author', book.author)
    for (const file of files) {
      formData.append('files', file)
    }
    if (book.coverDataUrl) formData.append('cover', coverFile(book.coverDataUrl))

    markSent(item.id)
    // The copy on the device stays: it is what plays offline, with its place and bookmarks
    linkToCloud(item.id, (await api.uploadBook(formData)).id)

    toast.success(t('myLibrary.cloudUploadDone'))
    await loadUserBooks()
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) showPaywall.value = true
    else {
      // The server may have the book all the same
      if (!(e instanceof ApiError)) await loadCopies()
      if (!inCloud.value.has(item.id)) toast.error(errorText(e))
    }
  } finally {
    uploadingToCloud.value = null
  }
}
</script>

<template>
  <div>
    <!-- Header (adding books lives in the "+" button) -->
    <div class="mb-5">
      <h1 class="page-title">{{ t('myLibrary.title') }}</h1>
      <p v-if="totalCount" class="mt-1 text-[13px] text-(--t3)">{{ totalCount }} {{ t('plural.book', totalCount) }}</p>
      <nav class="scrollbar-hide mt-3 flex gap-2 overflow-x-auto">
        <router-link to="/collections" class="btn btn-ghost min-h-11 shrink-0">{{
          t('collections.title')
        }}</router-link>
        <router-link to="/memory" class="btn btn-ghost min-h-11 shrink-0">{{ t('memory.title') }}</router-link>
        <router-link v-if="isLoggedIn" to="/history" class="btn btn-ghost min-h-11 shrink-0">
          {{ t('history.title') }}
        </router-link>
      </nav>
      <router-link
        v-if="isGuest && serverReachable && totalCount"
        to="/login"
        class="mt-2 inline-flex min-h-11 items-center gap-1 text-[13px] text-(--t3) no-underline"
        data-testid="only-here"
      >
        {{ t('myLibrary.onlyHere') }}
        <span class="font-medium text-(--accent)">{{ t('nav.login') }}</span>
      </router-link>
    </div>

    <!-- Narration on the server: running and failed -->
    <div v-if="jobs.length" class="card mb-6 space-y-1 py-3 pr-1 pl-4">
      <h2 class="section-label">{{ t('myLibrary.conversion') }}</h2>
      <div v-for="job in jobs" :key="job.id" class="flex items-center gap-2" data-testid="narration">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <IconMicrophone :size="14" class="shrink-0 text-violet-400" />
            <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-(--t1)">{{ job.title }}</span>
            <span class="text-[12px] text-(--t3)">{{ job.done_chapters }}/{{ job.total_chapters }}</span>
          </div>
          <p v-if="job.status === 'error'" class="mt-1 text-[12px] text-red-400">
            {{ t(job.no_text ? 'narrate.errEmpty' : 'errors.narration') }}
          </p>
          <ProgressBar v-else class="mt-1.5" :percent="job.progress" height="h-1.5" />
        </div>
        <button
          class="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--t3) transition-colors hover:bg-red-500/15 hover:text-red-400"
          :aria-label="
            t(job.status === 'error' ? 'myLibrary.removeNarration' : 'myLibrary.cancelNarration', { title: job.title })
          "
          @click="removeNarration(job)"
        >
          <IconX :size="16" />
        </button>
      </div>
    </div>

    <div v-if="showSearch" class="mb-4 flex gap-2">
      <SearchInput v-model="search" class="min-w-0 flex-1" :placeholder="t('library.search')" />
      <select v-model="sort" class="input-field min-h-11 max-w-[45%] px-3" :aria-label="t('myLibrary.sortAria')">
        <option v-for="(label, key) in sortLabels" :key="key" :value="key">{{ t(label) }}</option>
      </select>
    </div>

    <!-- Filter tabs (only when sources are mixed) -->
    <FilterChips v-if="visibleFilters.length" v-model="activeFilter" class="mb-5" :options="visibleFilters" />

    <FilterChips
      v-if="tags.length"
      class="mb-5"
      :options="tags.map((tag) => ({ key: tag, label: tag }))"
      :model-value="activeTag"
      @update:model-value="chosenTag = $event === activeTag ? '' : $event"
    />

    <div v-if="serverErrorText && items.length" class="card mb-5 flex items-center gap-3 py-1.5 pr-2 pl-4">
      <p class="min-w-0 flex-1 text-[13px] text-(--t2)">{{ serverErrorText }}</p>
      <button class="btn btn-ghost min-h-11 shrink-0" @click="reload">{{ t('common.retry') }}</button>
    </div>

    <!-- Loading (server list only — device books render immediately) -->
    <div v-if="loading && items.length === 0" class="space-y-1">
      <div v-for="i in 6" :key="i" class="flex items-center gap-3 px-2 py-2.5">
        <div class="skeleton h-14 w-14 flex-shrink-0 rounded-lg" />
        <div class="flex-1 space-y-2">
          <div class="skeleton h-3.5 w-3/4 rounded" />
          <div class="skeleton h-3 w-1/3 rounded" />
        </div>
      </div>
    </div>

    <EmptyState
      v-else-if="items.length === 0 && serverError"
      :icon="IconWifiOff"
      :title="serverErrorText"
      :action-label="t('common.retry')"
      @action="reload"
    />

    <!-- Empty state -->
    <div v-else-if="items.length === 0" class="flex flex-col items-center justify-center py-16 text-center">
      <IconFolder :size="48" class="mb-4 text-(--t3)" />
      <p class="mb-5 text-[14px] font-medium text-(--t2)">
        {{ activeFilter === 'all' ? t('myLibrary.emptyTitle') : t('myLibrary.emptyCategory') }}
      </p>
      <div v-if="serverActions" class="flex gap-3">
        <router-link to="/library" class="btn btn-secondary flex items-center gap-2 text-[13px]">
          {{ t('myLibrary.goToCatalog') }}
        </router-link>
        <router-link to="/upload" class="btn btn-primary flex items-center gap-2 text-[13px]">
          <IconPlus :size="16" />
          {{ t('fab.addBook') }}
        </router-link>
      </div>
      <!-- APK without the server: the user's cloud first when its key is here, then the device's own folders -->
      <div v-else class="flex gap-3">
        <router-link v-if="cloud.available.value" to="/cloud" class="btn btn-primary text-[13px]">
          {{ t('fab.cloud') }}
        </router-link>
        <router-link
          to="/scan-results"
          class="btn text-[13px]"
          :class="cloud.available.value ? 'btn-secondary' : 'btn-primary'"
        >
          {{ t('fab.scan') }}
        </router-link>
      </div>
    </div>

    <p v-else-if="listItems.length === 0" class="py-16 text-center text-[14px] text-(--t2)">
      {{ t('myLibrary.nothingFound') }}
    </p>

    <!-- Book list: one compact row per book -->
    <div v-else class="space-y-0.5">
      <div
        v-for="item in listItems"
        :key="item.id"
        class="group flex items-center rounded-xl pr-1 transition-colors hover:bg-white/[0.04]"
      >
        <router-link
          :to="{ name: 'book', params: { id: item.id } }"
          class="flex min-w-0 flex-1 items-center gap-3 px-2 py-2.5 no-underline"
        >
          <!-- Cover: image or the title's first letter -->
          <div class="h-14 w-14 flex-shrink-0 overflow-hidden rounded-lg bg-(--accent-soft)">
            <img
              v-if="item.coverSrc && !coverErrors.has(item.id)"
              :src="item.coverSrc"
              class="h-full w-full object-cover"
              alt=""
              loading="lazy"
              @error="coverErrors.add(item.id)"
            />
            <div v-else class="flex h-full w-full items-center justify-center text-[20px] font-bold text-(--accent)">
              {{ titleInitial(item.title) }}
            </div>
          </div>

          <!-- Title, author, where I am -->
          <div class="min-w-0 flex-1">
            <p
              class="line-clamp-2 text-[14px] leading-snug font-semibold"
              :class="item.id === currentId ? 'text-(--accent)' : 'text-(--t1)'"
            >
              {{ item.title }}
            </p>
            <p v-if="item.author" class="mt-0.5 truncate text-[12px] text-(--t2)">{{ item.author }}</p>
            <StatusBadge v-if="item.finished" class="mt-1" book-status="done" />
            <p v-else-if="item.trackCount" class="mt-0.5 text-[11px] text-(--t3)">
              <template v-if="item.pos">
                {{ t('player.trackN', { n: item.pos.trackIndex + 1, total: item.trackCount }) }}
              </template>
              <template v-else>{{ item.trackCount }} {{ t('plural.track', item.trackCount) }}</template>
            </p>
          </div>
        </router-link>

        <!-- Separate visible actions: touch, keyboard and mouse, without nested links. -->
        <div class="flex flex-shrink-0 items-center gap-1">
          <div v-if="uploadingToCloud === item.id" class="text-[11px] text-(--accent)">
            {{ t('upload.uploadingIndeterminate') }}
          </div>
          <button
            v-else-if="canSend(item.id)"
            class="flex h-11 w-11 items-center justify-center rounded-full text-(--t3) transition-colors hover:bg-white/10 hover:text-(--accent)"
            :title="t('myLibrary.cloudHint')"
            :aria-label="t('myLibrary.cloudHint')"
            @click.prevent="uploadToCloud(item)"
          >
            <IconUpload :size="14" />
          </button>
          <button
            class="flex h-11 w-11 items-center justify-center rounded-full text-(--t3) transition-colors hover:bg-red-500/15 hover:text-red-400"
            :aria-label="t('myLibrary.deleteAriaLabel')"
            @click.prevent.stop="handleDelete(item)"
          >
            <IconTrash :size="14" />
          </button>
        </div>
      </div>
    </div>

    <AddBookFab />
    <PaywallModal :open="showPaywall" reason="books" @close="showPaywall = false" />
  </div>
</template>
