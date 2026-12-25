<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Book } from '../../types'
import { bookCover } from '../../utils/bookCover'
import { useCategories } from '../../composables/useCategories'
import { usePlayer } from '../../composables/usePlayer'
import CategoryBadge from './CategoryBadge.vue'
import StatusBadge from './StatusBadge.vue'
import SourceBadge from './SourceBadge.vue'
import ProgressBar from './ProgressBar.vue'
import { IconStar, IconStarOutline, IconCheck } from './icons'
import { useDownloads } from '../../composables/useDownloads'

const { t } = useI18n()
const props = defineProps<{
  book: Book
  source?: 'library' | 'librivox' | 'user' | 'local'
  to?: string
  coverSrc?: string
}>()
const dl = useDownloads()
const { gradient: catGradient } = useCategories()
const player = usePlayer()
const isPlaying = computed(() => player.currentBook.value?.id === props.book.id)
const downloaded = computed(() => dl.isNative.value && dl.isBookDownloaded(props.book.id))
const coverLoaded = ref(false)
const coverError = ref(false)
const cover = computed(() => props.coverSrc || bookCover(props.book))
const hasCover = computed(() => !!cover.value && !coverError.value)

const coverPattern = 'radial-gradient(circle at 50% 50%, rgba(255,255,255,0.1) 0%, transparent 50%)'
</script>

<template>
  <router-link
    v-ripple
    :to="to || `/book/${book.id}`"
    class="card card-hover group relative block overflow-hidden no-underline"
  >
    <!-- Gradient backdrop (shorter) -->
    <div class="relative h-28 overflow-hidden" :style="{ background: catGradient(book.category) }">
      <img
        v-if="hasCover"
        :src="cover"
        :alt="book.author ? `${book.title} — ${book.author}` : book.title"
        class="absolute inset-0 h-full w-full object-cover transition-opacity duration-300"
        :class="coverLoaded ? 'opacity-100 blur-[1px] brightness-75' : 'opacity-0'"
        @load="coverLoaded = true"
        @error="coverError = true"
      />
      <div v-if="!coverLoaded" class="absolute inset-0" :style="{ background: coverPattern }" />
      <div
        class="absolute inset-0"
        style="background: linear-gradient(to bottom, transparent 20%, rgba(0, 0, 0, 0.7) 100%)"
      />

      <!-- Top badges -->
      <div class="absolute top-2.5 right-3 left-3 z-10 flex items-start justify-between">
        <CategoryBadge :category="book.category" />
        <div class="flex items-center gap-1.5">
          <SourceBadge v-if="source" :source="source" />
          <span v-if="book.book_status" class="flex rounded-md bg-(--card-solid)">
            <StatusBadge :book-status="book.book_status" />
          </span>
        </div>
      </div>
    </div>

    <!-- Floating cover thumbnail -->
    <div class="relative px-4">
      <div class="-mt-10 mb-3 flex items-end gap-3">
        <div
          class="relative h-20 w-20 flex-shrink-0 overflow-hidden rounded-lg shadow-lg ring-2"
          :class="isPlaying ? 'now-playing-ring ring-(--accent)' : 'ring-(--card-solid)'"
        >
          <img
            v-if="hasCover"
            :src="cover"
            :alt="book.author ? `${book.title} — ${book.author}` : book.title"
            class="h-full w-full object-cover"
            @error="coverError = true"
          />
          <div
            v-else
            class="flex h-full w-full items-center justify-center"
            :style="{
              background: catGradient(book.category),
              backgroundImage: coverPattern,
            }"
          >
            <span class="text-[20px] font-bold text-white/60">{{ book.title.charAt(0) }}</span>
          </div>
          <span
            v-if="downloaded"
            class="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-(--success) text-white shadow"
          >
            <IconCheck :size="10" />
          </span>
        </div>
        <div class="min-w-0 pb-1">
          <h3
            class="line-clamp-2 text-[14px] leading-snug font-semibold text-(--t1) transition-colors group-hover:text-white"
            :title="book.title"
          >
            {{ book.title }}
          </h3>
        </div>
      </div>

      <!-- Author / Reader -->
      <p
        v-if="book.author || book.reader"
        class="mb-3 line-clamp-1 text-[12px] text-(--t2)"
        :title="book.author || book.reader"
      >
        {{ book.author
        }}<span v-if="book.reader && book.reader !== book.author" class="text-(--t3)"
          >{{ book.author ? ' · ' : '' }}{{ book.reader }}</span
        >
      </p>

      <!-- Progress bar -->
      <div v-if="book.progress > 0" class="mb-2.5">
        <div class="mb-1 flex items-center justify-between">
          <span class="text-[11px] font-medium text-(--t3)">{{ t('library.sortProgress') }}</span>
          <span class="text-[11px] font-bold text-(--accent)">{{ book.progress }}%</span>
        </div>
        <ProgressBar :percent="book.progress" height="h-1.5" />
      </div>

      <!-- Tags + Rating -->
      <div class="mt-auto flex items-center justify-between pb-4">
        <div v-if="book.tags.length" class="flex min-w-0 flex-1 gap-1 overflow-hidden">
          <span
            v-for="tag in book.tags.slice(0, 2)"
            :key="tag"
            class="max-w-[80px] flex-shrink-0 truncate rounded-md px-2 py-0.5 text-[11px] font-medium text-(--t3)"
            style="background: rgba(255, 255, 255, 0.05)"
          >
            {{ tag }}
          </span>
          <span v-if="book.tags.length > 2" class="flex-shrink-0 text-[11px] text-(--t3)">
            +{{ book.tags.length - 2 }}
          </span>
        </div>

        <div v-if="book.rating" class="ml-2 flex flex-shrink-0 gap-0.5 text-(--warning)/70">
          <template v-for="s in 5" :key="s">
            <component :is="s <= book.rating ? IconStar : IconStarOutline" :size="11" />
          </template>
        </div>
      </div>
    </div>
  </router-link>
</template>
