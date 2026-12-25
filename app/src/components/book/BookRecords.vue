<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBackLayer } from '../../composables/useBackLayers'
import { useRecords } from '../../composables/useRecords'
import { useToast } from '../../composables/useToast'
import type { Book, Collection, Quote } from '../../types'
import { shareListening } from '../../utils/shareListening'
import BottomSheet from '../layout/BottomSheet.vue'
import CheckList from '../shared/CheckList.vue'
import StarRating from '../shared/StarRating.vue'
import { IconEdit, IconLibrary, IconQuote, IconTag } from '../shared/icons'
import BookNotes from './BookNotes.vue'
import BookQuotes from './BookQuotes.vue'

const props = defineProps<{ book: Book }>()
const { t } = useI18n()
const toast = useToast()
const records = useRecords()

const note = ref('')
const rating = ref(0)
const tags = ref<string[]>([])
const allTags = ref<string[]>([])
const quotes = ref<Quote[]>([])
const collections = ref<Collection[]>([])
const quoteDraft = ref('')
/** The text of a note that could not be saved: the field keeps it for the next try */
const unsavedNote = ref<string>()

/** Quotes of earlier versions know their book by its name only */
const isOfThisBook = (quote: Quote) =>
  quote.bookId ? quote.bookId === props.book.id : quote.book === props.book.title && quote.author === props.book.author

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

async function load() {
  const { id } = props.book
  const [savedNote, savedRating, tagged, allQuotes, allCollections] = await Promise.all([
    records.getBookRecord('notes', id),
    records.getBookRecord('ratings', id),
    records.getBookRecords('tags'),
    records.getQuotes(),
    records.getCollections(),
  ])
  if (id !== props.book.id) return
  note.value = savedNote ?? ''
  rating.value = savedRating ?? 0
  tags.value = tagged[id] ?? []
  allTags.value = [...new Set(Object.values(tagged).flat())].sort(byName)
  quotes.value = allQuotes.filter(isOfThisBook)
  collections.value = allCollections.sort((a, b) => byName(a.name, b.name))
}
watch([() => props.book.id, records.version], () => load().catch(() => toast.error(t('common.loadError'))), {
  immediate: true,
})
watch(
  () => props.book.id,
  () => ((quoteDraft.value = ''), (unsavedNote.value = undefined)),
)

/** False: not saved, and the listener has been told */
async function change(action: () => Promise<unknown>, done?: string, undo?: () => Promise<unknown>) {
  try {
    await action()
    if (done && undo) toast.success(done, { label: t('common.undo'), run: () => void change(undo) })
    return true
  } catch {
    toast.error(t('book.recordError'))
    return false
  }
}

const setRating = (value: number) => change(() => records.saveBookRecord('ratings', props.book.id, value))

async function saveNote(text: string, from: string) {
  const { id } = props.book
  const before = note.value
  const save = () => records.saveBookRecord('notes', id, text, from)
  if (text || !before) {
    unsavedNote.value = (await change(save)) || id !== props.book.id ? undefined : text
    return
  }
  return change(save, t('book.noteDeleted'), () => records.saveBookRecord('notes', id, before, ''))
}

async function addQuote(text: string) {
  const { id, title, author } = props.book
  const quote = { text, book: title, author, ts: new Date().toISOString(), bookId: id }
  if (!(await change(() => records.addQuote(quote)))) quoteDraft.value ||= text
}

const editQuote = (quote: Quote, text: string) => change(() => records.editQuote(quote, text))

function removeQuote(quote: Quote) {
  const { text, book, author, ts, bookId } = quote
  const undo = () => records.addQuote({ text, book, author, ts, bookId })
  return change(() => records.removeQuote(quote), t('book.quoteDeleted'), undo)
}

async function shareQuote(quote: Quote) {
  try {
    await shareListening({ title: quote.book, author: quote.author, chapter: '', note: quote.text })
  } catch {
    toast.error(t('player.shareError'))
  }
}

/** A copy of the old ones: IndexedDB refuses the reactive list */
const saveTags = (next: string[]) => {
  const before = [...tags.value]
  return change(() => records.saveBookRecord('tags', props.book.id, next, before))
}
/** Taken off its last book, a tag is gone altogether */
async function toggleTag(tag: string) {
  const { id } = props.book
  const before = [...tags.value]
  const next = toggled(before, tag)
  const others = Object.entries(await records.getBookRecords('tags')).filter(([other]) => other !== id)
  if (next.includes(tag) || others.some(([, list]) => list.includes(tag))) return saveTags(next)
  const save = (list: string[], from: string[]) => () => records.saveBookRecord('tags', id, list, from)
  return change(save(next, before), t('book.tagDeleted'), save(before, next))
}
const toggled = (list: string[], key: string) => (list.includes(key) ? list.filter((x) => x !== key) : [...list, key])

/** A tag goes from every book that has it, and comes back to the same ones */
async function removeTag(tag: string) {
  const before = Object.entries(await records.getBookRecords('tags')).filter(([, list]) => list.includes(tag))
  const undo = async () => {
    for (const [id, list] of before) {
      const without = list.filter((other) => other !== tag)
      await records.saveBookRecord('tags', id, list, without)
    }
  }
  return change(() => records.renameTag(tag, ''), t('book.tagDeleted'), undo)
}

const collectionOf = (key: string) => collections.value.find((c) => String(c.id) === key)!
const inCollections = computed(() => collections.value.filter((c) => c.books.includes(props.book.id)))
function toggleCollection(key: string) {
  const col = collectionOf(key)
  return change(() => records.editCollection(col, { books: toggled(col.books, props.book.id) }))
}

function removeCollection(key: string) {
  const col = collectionOf(key)
  const undo = () => records.addCollection(col.name, col.books)
  return change(() => records.removeCollection(col), t('collections.deleted'), undo)
}

type Sheet = 'note' | 'quotes' | 'tags' | 'collections'
const sheet = ref<Sheet | null>(null)
const close = () => (sheet.value = null)
useBackLayer(() => sheet.value !== null, close)

const tiles = computed<{ key: Sheet; icon: Component; label: string; value: string }[]>(() => [
  { key: 'note', icon: IconEdit, label: t('memory.note'), value: note.value },
  { key: 'quotes', icon: IconQuote, label: t('book.quotes'), value: String(quotes.value.length || '') },
  { key: 'tags', icon: IconTag, label: t('book.tags'), value: tags.value.join(', ') },
  {
    key: 'collections',
    icon: IconLibrary,
    label: t('collections.title'),
    value: inCollections.value.map((c) => c.name).join(', '),
  },
])
const sheetLabel = computed(() => tiles.value.find((tile) => tile.key === sheet.value)?.label ?? '')
</script>

<template>
  <section>
    <StarRating :model-value="rating" @update:model-value="setRating" />
    <div class="mt-1 grid grid-cols-2 gap-2 xl:grid-cols-4">
      <button
        v-for="tile in tiles"
        :key="tile.key"
        class="flex min-h-13 min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border-0 bg-white/[0.04] px-3 py-2 text-left transition-colors hover:bg-white/[0.07]"
        :data-testid="`open-${tile.key}`"
        @click="sheet = tile.key"
      >
        <component
          :is="tile.icon"
          :size="16"
          class="shrink-0"
          :class="tile.value ? 'text-(--accent)' : 'text-(--t3)'"
        />
        <span class="min-w-0">
          <span class="block truncate text-[13px] font-medium text-(--t1)">{{ tile.label }}</span>
          <span v-if="tile.value" class="block truncate text-[12px] text-(--t3)">{{ tile.value }}</span>
        </span>
      </button>
    </div>

    <BottomSheet :open="sheet !== null" :label="sheetLabel" @close="close">
      <h2 class="m-0 px-3 pb-3 text-[16px] font-bold text-(--t1)">{{ sheetLabel }}</h2>
      <BookNotes v-if="sheet === 'note'" :note="note" :draft="unsavedNote" @save="saveNote" @close="close" />
      <BookQuotes
        v-else-if="sheet === 'quotes'"
        v-model:draft="quoteDraft"
        :quotes="quotes"
        :edit="editQuote"
        @add="addQuote"
        @share="shareQuote"
        @remove="removeQuote"
      />
      <CheckList
        v-else-if="sheet === 'tags'"
        editable
        :placeholder="t('book.newTag')"
        :items="allTags.map((tag) => ({ key: tag, label: tag, checked: tags.includes(tag) }))"
        @toggle="toggleTag"
        @add="saveTags([...tags, $event])"
        @rename="(tag, name) => change(() => records.renameTag(tag, name))"
        @remove="removeTag"
      />
      <CheckList
        v-else-if="sheet === 'collections'"
        editable
        :placeholder="t('collections.new')"
        :items="collections.map((c) => ({ key: String(c.id), label: c.name, checked: c.books.includes(book.id) }))"
        @toggle="toggleCollection"
        @add="(name) => change(() => records.addCollection(name, [book.id]))"
        @rename="(key, name) => change(() => records.editCollection(collectionOf(key), { name }))"
        @remove="removeCollection"
      />
    </BottomSheet>
  </section>
</template>
