<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Capacitor } from '@capacitor/core'
import { useAuth } from '@/composables/useAuth'
import { useCloud } from '@/composables/useCloud'
import { useUserBooks } from '@/composables/useUserBooks'
import { useLocalBooks } from '@/composables/useLocalBooks'
import { useDownloads } from '@/composables/useDownloads'
import { useFileScanner } from '@/composables/useFileScanner'
import { useToast } from '@/composables/useToast'
import { usePlayer, resumePosition } from '@/composables/usePlayer'
import { useRecords } from '@/composables/useRecords'
import { api, userBookCoverUrl, coverUrl } from '@/api'
import { STORAGE } from '@/constants/storage'
import { errorText } from '@/utils/errorText'
import { titleInitial } from '@/utils/format'
import { matchesQuery } from '@/utils/search'
import { IconTrash, IconMicrophone, IconFolder, IconPlus, IconUpload } from '@/components/shared/icons'
import ProgressBar from '@/components/shared/ProgressBar.vue'
import SearchInput from '@/components/shared/SearchInput.vue'
import AddBookFab from '@/components/library/AddBookFab.vue'
import type { TTSJob, UserBook } from '@/types'

const { t } = useI18n()
const toast = useToast()
const { userBooks, ttsJobs, loading: ubLoading, loadUserBooks, loadTTSJobs, deleteBook, pollJob } = useUserBooks()
const { localBooks, removeLocalBook, linkToCloud, getLocalBook, getLocalAudioUrl } = useLocalBooks()
const downloads = useDownloads()
const { fsBooks, fetchMissingCovers, removeFsBook } = useFileScanner()
const scannedBooks = computed(() => Object.values(fsBooks.value))

// Catalog and upload need the server: the APK without it offers what works on the device (as the "+" menu does)
const { serverReachable, isLoggedIn } = useAuth()
const serverActions = computed(() => !Capacitor.isNativePlatform() || serverReachable.value)
const cloud = useCloud()

const activeFilter = ref<'all' | 'downloaded' | 'local' | 'uploaded'>('all')
const coverErrors = ref(new Set<string>())
const activeJobs = computed(() => ttsJobs.value.filter((j: TTSJob) => j.status === 'processing'))

interface UnifiedItem {
  id: string
  title: string
  author: string
  source: 'downloaded' | 'local' | 'uploaded' | 'catalog'
  category?: string
  hasCover: boolean
  coverSrc?: string
  trackCount?: number
  slug?: string
  isPersonal?: boolean
  reader?: string
  addedAt?: string
}

/** Books of the device whose copy is on the server: one row for both */
const inCloud = computed(() => {
  const uploaded = new Set(userBooks.value.map((book) => book.id))
  return new Map(
    localBooks.value.flatMap(({ id, cloudId }) => (cloudId && uploaded.has(cloudId) ? [[id, cloudId]] : [])),
  )
})

const items = computed<UnifiedItem[]>(() => {
  const result: UnifiedItem[] = []

  // Downloaded books
  if (activeFilter.value === 'all' || activeFilter.value === 'downloaded') {
    for (const dm of downloads.downloadedBooks.value) {
      result.push({
        id: dm.bookId,
        title: dm.title ?? dm.bookId,
        author: dm.author ?? '',
        source: 'downloaded',
        hasCover: true,
        coverSrc: coverUrl(dm.bookId),
        trackCount: dm.tracks?.length,
        addedAt: dm.downloadedAt,
      })
    }
  }

  // Local books
  if (activeFilter.value === 'all' || activeFilter.value === 'local') {
    for (const lb of localBooks.value) {
      result.push({
        id: lb.id,
        title: lb.title,
        author: lb.author,
        source: 'local',
        hasCover: !!lb.coverDataUrl,
        coverSrc: lb.coverDataUrl,
        trackCount: lb.tracks.length,
        addedAt: lb.addedAt,
      })
    }
    // Scanned device books
    for (const sb of scannedBooks.value) {
      const onlineCover = localStorage.getItem(STORAGE.ONLINE_COVERS) === 'true' ? sb.coverUrl : undefined
      const cover = sb.coverDataUrl || onlineCover
      result.push({
        id: sb.id,
        title: sb.title,
        author: sb.author,
        source: 'local',
        hasCover: !!cover,
        coverSrc: cover,
        trackCount: sb.tracks.length,
        addedAt: sb.addedAt,
      })
    }
  }

  // Uploaded / TTS books + owned catalog books
  if (activeFilter.value === 'all' || activeFilter.value === 'uploaded') {
    const copies = new Set(activeFilter.value === 'all' ? inCloud.value.values() : [])
    for (const ub of userBooks.value) {
      if (copies.has(ub.id)) continue
      const isCatalog = (ub.source as string) === 'catalog'
      result.push({
        id: ub.id,
        title: ub.title,
        author: ub.author,
        source: isCatalog ? 'catalog' : 'uploaded',
        category: isCatalog ? (ub as UserBook & { category?: string }).category : undefined,
        hasCover: ub.has_cover,
        coverSrc: isCatalog
          ? ub.has_cover
            ? coverUrl(ub.id)
            : undefined
          : ub.has_cover
            ? userBookCoverUrl(ub.slug)
            : undefined,
        trackCount: ub.mp3_count,
        slug: ub.slug,
        isPersonal: true,
        reader: ub.reader,
        addedAt: ub.created_at,
      })
    }
  }

  return result
})

const totalCount = computed(() => {
  return (
    downloads.downloadedBooks.value.length +
    localBooks.value.length +
    scannedBooks.value.length +
    userBooks.value.length -
    inCloud.value.size
  )
})

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

// ── Tags ──
const { version, getBookRecords } = useRecords()
const tagsByBook = ref<Record<string, string[]>>({})
watch(version, async () => (tagsByBook.value = await getBookRecords('tags').catch(() => ({}))), { immediate: true })
const tagsOf = (id: string) => tagsByBook.value[id] ?? []
const tags = computed(() => [...new Set(items.value.flatMap((item) => tagsOf(item.id)))].sort(byText))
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
  title: (a: ListItem, b: ListItem) => byText(a.title, b.title),
  author: (a: ListItem, b: ListItem) =>
    Number(!a.author) - Number(!b.author) || byText(a.author, b.author) || byText(a.title, b.title),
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

function stopDeleted(id: string) {
  if (player.currentBook.value?.id === id) player.closePlayer()
}

function rank(item: { id: string; pos: unknown }): number {
  if (item.id === currentId.value) return 0
  return item.pos ? 1 : 2
}

// Filter chips only when the library mixes sources (device-only library needs none)
const sourceCounts = computed<Record<string, number>>(() => ({
  downloaded: downloads.downloadedBooks.value.length,
  local: localBooks.value.length + scannedBooks.value.length,
  uploaded: userBooks.value.length,
}))
const visibleFilters = computed(() => {
  const present = filters.filter((f) => f.key !== 'all' && (sourceCounts.value[f.key] ?? 0) > 0)
  return present.length > 1 ? [filters[0]!, ...present] : []
})

onMounted(async () => {
  await Promise.all([loadUserBooks(), loadTTSJobs()])

  // Fetch covers in background for scanned books without covers
  fetchMissingCovers()

  for (const job of activeJobs.value) {
    pollJob(job.id, (j: TTSJob) => {
      const idx = ttsJobs.value.findIndex((x: TTSJob) => x.id === j.id)
      if (idx >= 0) ttsJobs.value[idx] = j
      if (j.status === 'done') {
        toast.success(t('myLibrary.ttsComplete', { title: j.title }))
        loadUserBooks()
      }
    })
  }
})

async function handleDelete(item: UnifiedItem) {
  // A book from the device's own folders leaves the library only: its files stay, a scan brings it back
  if (item.id.startsWith('fs:')) {
    if (!confirm(t('myLibrary.removeFsConfirm', { title: item.title }))) return
    try {
      removeFsBook(item.id)
      stopDeleted(item.id)
      toast.success(t('myLibrary.removedFs'))
    } catch {
      toast.error(t('myLibrary.deleteError'))
    }
    return
  }
  if (!confirm(t('myLibrary.deleteConfirm', { title: item.title }))) return
  try {
    if (item.source === 'local') {
      await removeLocalBook(item.id)
    } else if (item.source === 'catalog') {
      await api.deleteOwnedBook(item.id)
    } else if (item.source === 'uploaded' && item.slug) {
      await deleteBook(item.slug)
    } else if (item.source === 'downloaded') {
      await downloads.deleteBook(item.id)
    }
    stopDeleted(item.id)
    toast.success(t('myLibrary.deleted'))
  } catch {
    toast.error(t('myLibrary.deleteError'))
  }
}

const filters: { key: 'all' | 'downloaded' | 'local' | 'uploaded'; labelKey: string; titleKey?: string }[] = [
  { key: 'all', labelKey: 'myLibrary.filterAll' },
  { key: 'downloaded', labelKey: 'myLibrary.filterDownloaded', titleKey: 'myLibrary.filterDownloadedHint' },
  { key: 'local', labelKey: 'myLibrary.filterLocal', titleKey: 'myLibrary.filterLocalHint' },
  { key: 'uploaded', labelKey: 'myLibrary.filterUploaded', titleKey: 'myLibrary.filterUploadedHint' },
]

const uploadingToCloud = ref<string | null>(null)

async function uploadToCloud(item: UnifiedItem) {
  if (!item.id.startsWith('lb:') || uploadingToCloud.value) return

  const book = getLocalBook(item.id)
  if (!book || !book.tracks.length) {
    toast.error(t('myLibrary.fsNotFound'))
    return
  }

  uploadingToCloud.value = item.id

  try {
    const files: File[] = []
    for (const track of book.tracks) {
      const url = await getLocalAudioUrl(item.id, track.index)
      if (!url) continue
      const res = await fetch(url)
      const blob = await res.blob()
      files.push(new File([blob], track.filename || `chapter-${track.index + 1}.mp3`, { type: 'audio/mpeg' }))
    }

    if (!files.length) {
      toast.error(t('myLibrary.noTracks'))
      return
    }

    if (files.length !== book.tracks.length) {
      toast.error(t('myLibrary.cloudUploadFailed'))
      return
    }

    const formData = new FormData()
    formData.append('title', book.title)
    formData.append('author', book.author)
    for (const file of files) {
      formData.append('files', file)
    }

    // The copy on the device stays: it is what plays offline, with its place and bookmarks
    linkToCloud(item.id, (await api.uploadBook(formData)).id)

    toast.success(t('myLibrary.cloudUploadDone'))
    await loadUserBooks()
  } catch (e) {
    toast.error(errorText(e))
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
      <p class="mt-1 text-[13px] text-(--t3)">
        {{ totalCount > 0 ? `${totalCount} ${t('plural.book', totalCount)}` : t('myLibrary.noBooks') }}
      </p>
      <nav class="scrollbar-hide mt-3 flex gap-2 overflow-x-auto">
        <router-link to="/collections" class="btn btn-ghost min-h-11 shrink-0">{{
          t('collections.title')
        }}</router-link>
        <router-link to="/memory" class="btn btn-ghost min-h-11 shrink-0">{{ t('memory.title') }}</router-link>
        <router-link v-if="isLoggedIn" to="/history" class="btn btn-ghost min-h-11 shrink-0">
          {{ t('history.title') }}
        </router-link>
      </nav>
    </div>

    <!-- Active TTS Jobs -->
    <div v-if="activeJobs.length" class="card mb-6 space-y-3 px-4 py-3">
      <h2 class="section-label">{{ t('myLibrary.conversion') }}</h2>
      <div v-for="job in activeJobs" :key="job.id">
        <div class="mb-1.5 flex items-center justify-between">
          <div class="flex items-center gap-2">
            <IconMicrophone :size="14" class="text-violet-400" />
            <span class="text-[13px] font-medium text-(--t1)">{{ job.title }}</span>
          </div>
          <span class="text-[12px] text-(--t3)">{{ job.done_chapters }}/{{ job.total_chapters }}</span>
        </div>
        <ProgressBar :percent="job.progress" height="h-1.5" />
      </div>
    </div>

    <div v-if="showSearch" class="mb-4 flex gap-2">
      <SearchInput v-model="search" class="min-w-0 flex-1" :placeholder="t('library.search')" />
      <select v-model="sort" class="input-field min-h-11 max-w-[45%] px-3" :aria-label="t('myLibrary.sortAria')">
        <option v-for="(label, key) in sortLabels" :key="key" :value="key">{{ t(label) }}</option>
      </select>
    </div>

    <!-- Filter tabs (only when sources are mixed) -->
    <div v-if="visibleFilters.length" class="scrollbar-hide mb-5 flex gap-2 overflow-x-auto">
      <button
        v-for="f in visibleFilters"
        :key="f.key"
        class="min-h-11 flex-shrink-0 cursor-pointer rounded-full border px-4 text-[12px] font-medium transition-colors"
        :class="
          activeFilter === f.key
            ? 'border-white/10 bg-white/[0.08] text-(--t1)'
            : 'border-transparent text-(--t3) hover:bg-white/5 hover:text-(--t2)'
        "
        :title="f.titleKey ? t(f.titleKey) : undefined"
        @click="activeFilter = f.key"
      >
        {{ t(f.labelKey) }}
      </button>
    </div>

    <div v-if="tags.length" class="scrollbar-hide mb-5 flex gap-2 overflow-x-auto">
      <button
        v-for="tag in tags"
        :key="tag"
        class="min-h-11 shrink-0 cursor-pointer rounded-full border px-4 text-[12px] font-medium transition-colors"
        :class="
          activeTag === tag
            ? 'border-(--accent)/20 bg-(--accent-soft) text-(--accent)'
            : 'border-white/[0.08] bg-transparent text-(--t2) hover:bg-white/5'
        "
        :aria-pressed="activeTag === tag"
        @click="chosenTag = activeTag === tag ? '' : tag"
      >
        {{ tag }}
      </button>
    </div>

    <!-- Loading (server list only — device books render immediately) -->
    <div v-if="ubLoading && items.length === 0" class="space-y-1">
      <div v-for="i in 6" :key="i" class="flex items-center gap-3 px-2 py-2.5">
        <div class="skeleton h-14 w-14 flex-shrink-0 rounded-lg" />
        <div class="flex-1 space-y-2">
          <div class="skeleton h-3.5 w-3/4 rounded" />
          <div class="skeleton h-3 w-1/3 rounded" />
        </div>
      </div>
    </div>

    <!-- Empty state -->
    <div v-else-if="items.length === 0" class="flex flex-col items-center justify-center py-16 text-center">
      <IconFolder :size="48" class="mb-4 text-(--t3)" />
      <p class="mb-2 text-[14px] font-medium text-(--t2)">
        {{ activeFilter === 'all' ? t('myLibrary.emptyTitle') : t('myLibrary.emptyCategory') }}
      </p>
      <p class="mb-5 text-[13px] text-(--t3)">
        {{ serverActions ? t('myLibrary.emptyDesc') : t('myLibrary.emptyDescDevice') }}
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
      <!-- APK without the server: the owner's cloud first when its key is here, then the device's own folders -->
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
            <p v-if="item.trackCount" class="mt-0.5 text-[11px] text-(--t3)">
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
            {{ t('myLibrary.uploading') }}
          </div>
          <button
            v-else-if="serverActions && item.id.startsWith('lb:') && !inCloud.has(item.id)"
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
  </div>
</template>
