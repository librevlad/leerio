<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { isCatalogBook, readMemoryData, useLocalData } from '../composables/useLocalData'
import { useBookmarks } from '../composables/useBookmarks'
import { useFileScanner } from '../composables/useFileScanner'
import { useKnownBooks } from '../composables/useKnownBooks'
import { useLocalBooks } from '../composables/useLocalBooks'
import { readChapters, usePlayer } from '../composables/usePlayer'
import { useRecords } from '../composables/useRecords'
import { trackDisplayName } from '../utils/format'
import { withEdited } from '../utils/edited'
import { marksIn } from '../utils/places'
import { collectMemory, searchMemory, type MemoryEntry } from '../utils/memory'
import { shareListening } from '../utils/shareListening'
import { useToast } from '../composables/useToast'
import type { Bookmark, Quote, Track } from '../types'
import FilterChips from '../components/shared/FilterChips.vue'
import EntryEditor from '../components/shared/EntryEditor.vue'
import LongText from '../components/shared/LongText.vue'
import { IconEdit } from '../components/shared/icons'

const { t } = useI18n()
const toast = useToast()
const records = useRecords()
const player = usePlayer()
const { books, loadSeen, loadCatalog } = useKnownBooks()
const query = ref('')
const loading = ref(true)
const failed = ref(false)
const chosenKind = ref<MemoryEntry['kind'] | 'all'>('all')
const kinds = computed(() => {
  const present = (['bookmark', 'note', 'quote'] as const).filter((kind) => entries.value.some((e) => e.kind === kind))
  if (present.length < 2) return []
  return [
    { key: 'all' as const, label: t('myLibrary.filterAll') },
    ...present.map((kind) => ({ key: kind, label: KIND_NAMES[kind].many() })),
  ]
})
const KIND_NAMES = {
  bookmark: { one: () => t('memory.bookmark'), many: () => t('memory.bookmarks') },
  note: { one: () => t('memory.note'), many: () => t('memory.notes') },
  quote: { one: () => t('memory.quote'), many: () => t('memory.quotes') },
}
const kind = computed(() => (kinds.value.some(({ key }) => key === chosenKind.value) ? chosenKind.value : 'all'))
const matches = computed(() =>
  searchMemory(
    entries.value.filter((e) => kind.value === 'all' || e.kind === kind.value),
    query.value,
  ),
)
const visible = ref(100)
const shown = computed(() => withEdited(matches.value.slice(0, visible.value), editing.value))

const collected = ref<Awaited<ReturnType<typeof readMemoryData>>>()
const entries = computed(() => (collected.value ? collectMemory(collected.value, [...books.value.values()]) : []))

// ── Names of the chapters ──
const { getTrackMeta } = useLocalData()
const { getLocalBook } = useLocalBooks()
const { getFsBook } = useFileScanner()
const tracks = ref(new Map<string, Pick<Track, 'filename'>[]>())

async function tracksOf(bookId: string) {
  return (
    (getLocalBook(bookId) ?? getFsBook(bookId))?.tracks ?? (await getTrackMeta(bookId).catch(() => undefined)) ?? []
  )
}

async function loadTracks() {
  const marked = new Set(entries.value.flatMap((e) => (e.bookId && e.track !== undefined ? [e.bookId] : [])))
  tracks.value = new Map(await Promise.all([...marked].map(async (id) => [id, await tracksOf(id)] as const)))
}

const chapters = computed(() => new Map([...tracks.value].map(([id, list]) => [id, marksIn(list)])))

/** The number of the chapter on this device. undefined: its file is not here */
function chapterIndex({ bookId, track, filename }: MemoryEntry): number | undefined {
  const chapterOf = chapters.value.get(bookId!)
  return chapterOf && track !== undefined ? chapterOf({ track, filename }) : track
}

function chapterName(entry: MemoryEntry): string {
  if (entry.track === undefined) return ''
  const index = chapterIndex(entry)
  const known = index === undefined ? undefined : tracks.value.get(entry.bookId!)?.[index]
  return trackDisplayName(known?.filename ?? entry.filename ?? '', index ?? entry.track, t)
}

function chapterLine(entry: MemoryEntry): string {
  const name = chapterName(entry)
  return chapterIndex(entry) === undefined ? t('player.chapterMissing', { name }) : name
}

async function refresh() {
  try {
    ;[collected.value] = await Promise.all([readMemoryData(), loadSeen()])
    await loadTracks()
    failed.value = false
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
  // Marks that came with sync may be of books this device has never seen
  if (entries.value.some((e) => e.bookId && isCatalogBook(e.bookId) && !books.value.has(e.bookId))) await loadCatalog()
}
watch(records.version, refresh, { immediate: true })

// ── Changing an entry ──
/** As it was when the listener began to change it */
const editing = ref<MemoryEntry | null>(null)
const markedBook = ref<string>()
const bookmarks = useBookmarks(markedBook)

async function change(action: () => Promise<unknown>, undo?: () => Promise<unknown>) {
  try {
    await action()
    editing.value = null
    await refresh()
    if (undo) toast.success(t('memory.deleted'), { label: t('common.undo'), run: () => void change(undo) })
  } catch {
    toast.error(t('book.recordError'))
  }
}

function save(text: string) {
  const { kind, bookId, source, text: from } = editing.value!
  return change(async () => {
    if (kind === 'quote') return records.editQuote(source as Quote, text)
    if (kind === 'note') return records.saveBookRecord('notes', bookId!, text, from)
    markedBook.value = bookId
    await bookmarks.setNote(source as Bookmark, text)
  })
}

function remove({ kind, bookId, source, text: note }: MemoryEntry) {
  if (kind === 'quote') {
    const quote = source as Quote
    const { text, book, author, ts } = quote
    return change(
      () => records.removeQuote(quote),
      () => records.addQuote({ text, book, author, ts, bookId: quote.bookId }),
    )
  }
  if (kind === 'note') {
    const save = (value: string, from: string) => records.saveBookRecord('notes', bookId!, value, from)
    return change(
      () => save('', note),
      () => save(note, ''),
    )
  }
  const bm = source as Bookmark
  markedBook.value = bookId
  return change(
    () => bookmarks.remove(bm),
    async () => {
      markedBook.value = bookId
      await bookmarks.add(bm.track, bm.time, bm.note, bm.filename ?? null)
    },
  )
}

function canPlay(entry: MemoryEntry) {
  const index = chapterIndex(entry)
  if (!entry.bookId || index === undefined || entry.seconds === undefined) return false
  const book = books.value.get(entry.bookId)
  return !!book && (book.mp3_count ?? 0) > index
}

async function playMoment(entry: MemoryEntry) {
  if (!canPlay(entry) || !entry.bookId) return
  const book = books.value.get(entry.bookId)!
  // An uploaded book that was not opened here yet: which chapter has the file is not known
  if (entry.filename && !tracks.value.get(entry.bookId)?.length) {
    await readChapters(entry.bookId).catch(() => {})
    await loadTracks()
  }
  const index = chapterIndex(entry)
  if (index !== undefined) await player.loadBook(book, index, true, entry.seconds)
}

async function share(entry: MemoryEntry) {
  try {
    await shareListening({
      title: entry.title || t('memory.unknownBook'),
      author: entry.author,
      chapter: chapterName(entry),
      seconds: entry.seconds,
      note: entry.text,
    })
  } catch {
    toast.error(t('player.shareError'))
  }
}
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <h1 class="page-title">{{ t('memory.title') }}</h1>
    <input
      v-model="query"
      class="input-field mt-5 w-full px-4 py-3"
      type="search"
      :placeholder="t('memory.search')"
      :aria-label="t('memory.search')"
      @input="visible = 100"
    />
    <FilterChips
      v-if="kinds.length"
      class="mt-3"
      :options="kinds"
      :model-value="kind"
      @update:model-value="((chosenKind = $event), (visible = 100))"
    />
    <p v-if="loading" class="mt-5 text-(--t3)">{{ t('memory.loading') }}</p>
    <div v-else-if="failed" class="mt-5">
      <p>{{ t('common.loadError') }}</p>
      <button class="btn btn-ghost mt-2 min-h-11" @click="refresh">{{ t('memory.retry') }}</button>
    </div>
    <p v-else-if="!shown.length" class="card mt-5 p-4 text-[13px] text-(--t3)">
      {{ query ? t('memory.noResults') : t('memory.empty') }}
    </p>
    <div v-else class="mt-5 space-y-3">
      <article v-for="entry in shown" :key="entry.id" class="card space-y-2 p-4">
        <p class="text-[11px] font-semibold text-(--accent)">{{ KIND_NAMES[entry.kind].one() }}</p>
        <router-link
          v-if="entry.bookId"
          :to="{ name: 'book', params: { id: entry.bookId } }"
          class="font-semibold text-(--t1)"
        >
          {{ entry.title || t('memory.unknownBook') }}
        </router-link>
        <p v-else class="font-semibold text-(--t1)">{{ entry.title || t('memory.unknownBook') }}</p>
        <p v-if="entry.author" class="text-[12px] text-(--t3)">{{ entry.author }}</p>
        <p v-if="entry.track !== undefined" class="text-[12px] break-words text-(--t3)">
          {{ chapterLine(entry) }} · {{ player.formatTime(entry.seconds ?? 0) }}
        </p>
        <EntryEditor
          v-if="editing?.id === entry.id"
          class="pt-1"
          :text="editing.text"
          :label="KIND_NAMES[entry.kind].one()"
          :optional="entry.kind === 'bookmark'"
          @save="save"
          @cancel="editing = null"
          @remove="remove(entry)"
        />
        <LongText v-else-if="entry.text" class="text-[14px] text-(--t2)" :text="entry.text" />
        <div v-if="editing?.id !== entry.id" class="flex flex-wrap gap-2">
          <button v-if="canPlay(entry)" class="btn btn-primary min-h-11 text-[12px]" @click="playMoment(entry)">
            {{ t('memory.playMoment') }}
          </button>
          <button class="btn btn-ghost min-h-11 text-[12px]" @click="share(entry)">{{ t('book.share') }}</button>
          <button
            class="btn btn-ghost ml-auto min-h-11 min-w-11 justify-center"
            :aria-label="t('book.edit')"
            @click="editing = entry"
          >
            <IconEdit :size="16" />
          </button>
        </div>
      </article>
      <button
        v-if="matches.length > visible"
        class="btn btn-ghost min-h-11 w-full justify-center"
        @click="visible += 100"
      >
        {{ t('memory.more') }}
      </button>
    </div>
  </div>
</template>
