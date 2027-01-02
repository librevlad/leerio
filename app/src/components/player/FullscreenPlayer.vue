<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { usePlayer } from '../../composables/usePlayer'
import { useToast } from '../../composables/useToast'
import { bookCover } from '../../utils/bookCover'
import { trackDisplayName } from '../../utils/format'
import { useBackLayer } from '../../composables/useBackLayers'
import { useBookmarkHere } from '../../composables/useBookmarkHere'
import type { Bookmark } from '../../types'
import { shareListening } from '../../utils/shareListening'
import BottomSheet from '../layout/BottomSheet.vue'
import BookmarkList from './BookmarkList.vue'
import PlaybackError from './PlaybackError.vue'
import SleepMenu from './SleepMenu.vue'
import SpeedControl from './SpeedControl.vue'
import TrackList from './TrackList.vue'
import {
  IconChevronDown,
  IconChevronUp,
  IconPlay,
  IconPause,
  IconSkipForward,
  IconSkipBack,
  IconRewind15,
  IconForward30,
  IconSpeed,
  IconMoon,
  IconBookmark,
  IconBookmarkFilled,
  IconBookmarks,
  IconPlus,
  IconVolume,
  IconVolumeMute,
  IconList,
  IconMusic,
  IconX,
  IconCar,
} from '../shared/icons'

const { t } = useI18n()
const router = useRouter()
const toast = useToast()

const {
  currentBook,
  tracks,
  currentTrackIndex,
  isPlaying,
  currentTime,
  duration,
  volume,
  isFullscreen,
  playingOffline,
  playbackRate,
  sleepTimer,
  currentTrack,
  totalDuration,
  totalElapsed,
  overallProgress,
  lengthKnown,
  bookFinished,
  isLoading,
  chapterMissing,
  togglePlay,
  startSeek,
  endSeek,
  nextTrack,
  prevTrack,
  skipForward,
  skipBackward,
  setVolume,
  jumpTo,
  closeFullscreen,
  formatTime,
} = usePlayer()

const showTrackList = ref(false)
const menu = ref<'speed' | 'sleep' | 'volume' | null>(null)
const seekPreview = ref<number | null>(null)
const isSeeking = ref(false)
const coverError = ref(false)
const desktopTab = ref<'chapters' | 'bookmarks'>('chapters')
const showBookmarks = ref(false)

const closeMenu = () => (menu.value = null)
const toggleMenu = (name: 'speed' | 'sleep' | 'volume') => (menu.value = menu.value === name ? null : name)
const closeBookmarks = () => (showBookmarks.value = false)

watch(isFullscreen, () => {
  closeMenu()
  closeBookmarks()
})
useBackLayer(() => isFullscreen.value && !!currentBook.value, closeFullscreen)
useBackLayer(() => menu.value !== null, closeMenu)
useBackLayer(() => showBookmarks.value, closeBookmarks)

const { bookmarks, chapterOf, justMarked, add, addHere, setNote, remove } = useBookmarkHere()

async function saveBookmarkChange(change: () => Promise<void>, done?: string, undo?: () => void) {
  try {
    await change()
    if (done) toast.success(done, undo && { label: t('common.undo'), run: undo })
  } catch {
    toast.error(t('player.bookmarkError'))
  }
}

function deleteBookmark(bm: Bookmark) {
  const bookId = currentBook.value?.id
  const undo = () => void saveBookmarkChange(() => add(bm.track, bm.time, bm.note, bm.filename ?? null, bookId))
  return saveBookmarkChange(() => remove(bm), t('player.bookmarkDeleted'), undo)
}

const editBookmark = (bm: Bookmark, note: string) => saveBookmarkChange(() => setNote(bm, note))

function seekToBookmark(bm: Bookmark) {
  const index = chapterOf.value(bm)
  if (index === undefined) return
  jumpTo(index, bm.time)
  closeBookmarks()
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${h}${t('common.unitH')} ${m}${t('common.unitM')}`
  return `${m}${t('common.unitM')}`
}

function openCarMode() {
  closeFullscreen()
  router.push('/car')
}

const trackNameAt = (index: number) =>
  index < 0 ? '' : trackDisplayName(tracks.value[index]?.filename ?? '', index, t)
const isMarkHere = (bm: Bookmark) => chapterOf.value(bm) !== undefined
function chapterOfMark(bm: Bookmark): string {
  const index = chapterOf.value(bm)
  return index === undefined ? trackDisplayName(bm.filename!, bm.track, t) : trackNameAt(index)
}

const coverSrc = computed(() => (currentBook.value ? bookCover(currentBook.value) : ''))

watch(currentBook, () => {
  coverError.value = false
})

const trackLabel = computed(() => {
  if (!currentTrack.value) return ''
  return t('player.trackN', { n: currentTrackIndex.value + 1, total: tracks.value.length })
})

const seekPercent = computed(() => {
  if (!duration.value) return 0
  return Math.min(100, Math.max(0, (currentTime.value / duration.value) * 100))
})

const remainingTime = computed(() => {
  if (!duration.value) return '0:00'
  const remaining = duration.value - (seekPreview.value !== null ? seekPreview.value : currentTime.value)
  return '-' + formatTime(Math.max(0, remaining))
})

function goToBook() {
  if (!currentBook.value) return
  closeFullscreen()
  const id = currentBook.value.id
  router.push(`/book/${id}`)
}

function onSeekInput(e: Event) {
  const val = parseFloat((e.target as HTMLInputElement).value)
  if (!isFinite(val)) return
  seekPreview.value = val
  if (!isSeeking.value) {
    isSeeking.value = true
    startSeek()
  }
}

function onSeekChange(e: Event) {
  const val = parseFloat((e.target as HTMLInputElement).value)
  isSeeking.value = false
  seekPreview.value = null
  if (!isFinite(val)) return
  endSeek(val)
}

/** Play, pause, or play the finished book again */
const playAction = computed(() => {
  if (isPlaying.value) return t('player.pause')
  return bookFinished.value ? t('player.startOver') : t('player.play')
})

const sleepLabel = computed(() => {
  if (sleepTimer.value === null) return t('player.sleepLabel')
  return sleepTimer.value === 0 ? t('player.endOfTrack') : t('player.sleepMin', { n: sleepTimer.value })
})

async function shareBookmark(bm?: Bookmark) {
  const book = currentBook.value
  if (!book) return
  try {
    await shareListening({
      title: book.title,
      author: book.author,
      chapter: bm ? chapterOfMark(bm) : trackNameAt(currentTrackIndex.value),
      seconds: bm?.time ?? currentTime.value,
      note: bm?.note,
    })
  } catch {
    toast.error(t('player.shareError'))
  }
}

let swipeStartY = 0

function onSwipeStart(e: TouchEvent) {
  const touch = e.touches[0]
  if (touch) swipeStartY = touch.clientY
}

function onSwipeEnd(e: TouchEvent) {
  const touch = e.changedTouches[0]
  if (!touch) return
  const deltaY = touch.clientY - swipeStartY
  if (deltaY > 80) closeFullscreen()
}
</script>

<template>
  <transition name="fullscreen-player">
    <div
      v-if="isFullscreen && currentBook"
      data-testid="fullscreen-player"
      class="fixed inset-0 z-[100] flex flex-col overflow-hidden"
      style="background: linear-gradient(180deg, #0d0d16 0%, #07070e 100%)"
      @touchstart="onSwipeStart"
      @touchend="onSwipeEnd"
    >
      <!-- ═══════════════════════════════════════════ -->
      <!-- TWO PANELS                                 -->
      <!-- ═══════════════════════════════════════════ -->
      <div class="split:flex hidden h-full">
        <!-- Left panel: cover + controls -->
        <div class="relative flex w-[55%] flex-col items-center justify-center px-12">
          <!-- Ambient glow -->
          <div
            class="pointer-events-none absolute"
            style="
              width: 400px;
              height: 400px;
              background: radial-gradient(circle, rgba(255, 138, 0, 0.05) 0%, transparent 70%);
            "
          />

          <!-- Close button -->
          <button
            class="absolute top-5 left-5 z-[2] flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t3) transition-colors hover:text-(--t1)"
            :aria-label="t('player.minimizePlayer')"
            @click="closeFullscreen"
          >
            <IconX :size="20" />
          </button>

          <!-- Cover with progress ring -->
          <div class="relative z-[1] mb-7">
            <div
              class="h-[220px] w-[220px] overflow-hidden rounded-2xl"
              style="
                box-shadow:
                  0 20px 60px rgba(0, 0, 0, 0.5),
                  0 0 80px rgba(255, 138, 0, 0.06);
              "
            >
              <img
                v-if="coverSrc && !coverError"
                :src="coverSrc"
                alt=""
                class="h-full w-full object-cover"
                @error="coverError = true"
              />
              <div
                v-else
                class="flex h-full w-full items-center justify-center"
                style="background: linear-gradient(135deg, rgba(232, 146, 58, 0.15), rgba(232, 146, 58, 0.05))"
              >
                <IconMusic :size="56" class="text-(--t3)" />
              </div>
            </div>
            <!-- Progress ring -->
            <svg class="absolute -inset-[6px]" viewBox="0 0 232 232">
              <rect
                x="1.5"
                y="1.5"
                width="229"
                height="229"
                rx="21"
                fill="none"
                stroke="rgba(255,255,255,0.04)"
                stroke-width="3"
                pathLength="100"
              />
              <rect
                x="1.5"
                y="1.5"
                width="229"
                height="229"
                rx="21"
                fill="none"
                stroke="url(#desktop-progress-grad)"
                stroke-width="3"
                pathLength="100"
                :stroke-dasharray="100"
                :stroke-dashoffset="100 - overallProgress"
                stroke-linecap="round"
                style="transition: stroke-dashoffset 0.3s ease"
              />
              <defs>
                <linearGradient id="desktop-progress-grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stop-color="#ff8a00" />
                  <stop offset="100%" stop-color="#ffaa40" />
                </linearGradient>
              </defs>
            </svg>
            <!-- Progress badge -->
            <div
              v-if="overallProgress > 0"
              class="absolute -right-2 -bottom-2 rounded-full border border-(--border) px-2.5 py-0.5 text-[11px] font-semibold text-(--accent)"
              style="background: var(--card-solid)"
            >
              {{ Math.round(overallProgress) }}%
            </div>
          </div>

          <!-- Book info -->
          <div class="z-[1] w-full max-w-[420px] text-center">
            <p class="font-display truncate text-[20px] font-bold text-(--t1)">{{ currentBook.title }}</p>
            <p class="mt-1 flex items-center justify-center gap-2 text-[13px] text-(--t3)">
              <span class="truncate">{{ currentBook.author }}</span>
              <span
                v-if="playingOffline"
                class="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                style="box-shadow: 0 0 6px rgba(52, 211, 153, 0.5)"
              />
            </p>
            <p class="mt-1.5 text-[11px] text-(--t3)">
              <template v-if="!lengthKnown || !currentTrack">{{ trackLabel }}</template>
              <template v-else-if="totalElapsed > 60">
                {{ trackLabel }} · {{ formatDuration(totalElapsed) }} {{ t('player.listened') }} ·
                {{ formatDuration(Math.max(0, totalDuration - totalElapsed)) }}
                {{ t('player.remaining') }}
              </template>
              <template v-else> {{ trackLabel }} · {{ formatDuration(totalDuration) }} </template>
            </p>
          </div>

          <PlaybackError class="z-[1] mt-3" />

          <!-- Seek bar -->
          <div class="z-[1] mt-6 w-full max-w-[420px]">
            <div class="seek-bar-container" style="height: 24px">
              <div class="seek-bar-fill" :style="{ width: seekPercent + '%' }" style="height: 5px" />
              <input
                type="range"
                class="seek-bar-input"
                min="0"
                :max="duration || 0"
                step="0.1"
                :value="seekPreview !== null ? seekPreview : currentTime"
                style="height: 36px"
                @input="onSeekInput"
                @change="onSeekChange"
              />
            </div>
            <div class="mt-1 flex justify-between text-[12px]">
              <span class="text-(--t2) tabular-nums">{{
                formatTime(seekPreview !== null ? seekPreview : currentTime)
              }}</span>
              <span class="text-(--t3) tabular-nums">{{ remainingTime }}</span>
            </div>
          </div>

          <!-- Main controls -->
          <div class="z-[1] mt-5 flex items-center gap-5">
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              :aria-label="t('player.prevTrack')"
              :disabled="!!chapterMissing"
              @click="prevTrack"
            >
              <IconSkipBack :size="20" />
            </button>
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              style="background: rgba(255, 255, 255, 0.06)"
              :aria-label="t('player.back15')"
              :disabled="!!chapterMissing"
              @click="skipBackward()"
            >
              <IconRewind15 :size="22" />
            </button>
            <button
              class="flex h-14 w-14 items-center justify-center rounded-full border-0 transition-all"
              style="background: var(--gradient-accent); box-shadow: 0 4px 24px var(--accent-glow)"
              :aria-label="playAction"
              :disabled="isLoading"
              @click="togglePlay"
            >
              <div v-if="isLoading" class="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              <component :is="isPlaying ? IconPause : IconPlay" v-else :size="22" style="color: #fff" />
            </button>
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              style="background: rgba(255, 255, 255, 0.06)"
              :aria-label="t('player.forward30')"
              :disabled="!!chapterMissing"
              @click="skipForward(30)"
            >
              <IconForward30 :size="22" />
            </button>
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              :aria-label="t('player.nextTrack')"
              :disabled="!!chapterMissing"
              @click="nextTrack"
            >
              <IconSkipForward :size="20" />
            </button>
          </div>

          <!-- Secondary controls -->
          <div class="relative z-[10] mt-5 flex items-center gap-2">
            <button
              class="h-11 min-w-14 cursor-pointer rounded-lg border-0 px-2 text-[12px] font-bold transition-colors"
              :class="playbackRate !== 1 ? 'text-(--accent)' : 'text-(--t3) hover:text-(--t2)'"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-expanded="menu === 'speed'"
              @click="toggleMenu('speed')"
            >
              {{ playbackRate }}x
            </button>
            <button
              class="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border-0 transition-colors"
              :class="sleepTimer !== null ? 'text-(--accent)' : 'text-(--t3) hover:text-(--t2)'"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-label="t('player.sleepTimer')"
              :aria-expanded="menu === 'sleep'"
              @click="toggleMenu('sleep')"
            >
              <IconMoon :size="16" />
            </button>
            <button
              class="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border-0 text-(--t3) transition-colors hover:text-(--t2)"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-label="t('player.addBookmark')"
              :disabled="isLoading || !!chapterMissing"
              @click="addHere"
            >
              <component
                :is="justMarked ? IconBookmarkFilled : IconBookmark"
                :size="16"
                :class="{ 'icon-pop text-(--accent)': justMarked }"
              />
            </button>
            <button
              class="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border-0 text-[12px] text-(--t3) transition-colors"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-label="t('book.share')"
              :title="t('book.share')"
              @click="shareBookmark()"
            >
              ↗
            </button>
            <button
              class="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border-0 text-(--t3) transition-colors hover:text-(--t2)"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-label="t('player.volumeLabel')"
              :aria-expanded="menu === 'volume'"
              @click="toggleMenu('volume')"
            >
              <component :is="volume === 0 ? IconVolumeMute : IconVolume" :size="16" />
            </button>
            <button
              class="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border-0 text-(--t3) transition-colors hover:text-(--t2)"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-label="t('player.bookPage')"
              @click="goToBook"
            >
              <IconList :size="16" />
            </button>
            <button
              class="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border-0 text-(--t3) transition-colors hover:text-(--t2)"
              style="background: rgba(255, 255, 255, 0.04)"
              :aria-label="t('player.carMode')"
              @click="openCarMode"
            >
              <IconCar :size="16" />
            </button>
            <SpeedControl v-if="menu === 'speed'" class="player-menu" @close="closeMenu" />
            <SleepMenu v-else-if="menu === 'sleep'" class="player-menu" @close="closeMenu" />
            <div
              v-else-if="menu === 'volume'"
              class="player-menu rounded-xl border border-(--border) bg-(--card-solid) px-3 py-2"
            >
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                class="w-40"
                :aria-label="t('player.volumeLabel')"
                :value="volume"
                @input="(e) => setVolume(parseFloat((e.target as HTMLInputElement).value))"
              />
            </div>
          </div>
        </div>

        <!-- Right panel: chapters -->
        <div
          class="flex w-[45%] flex-col"
          style="background: rgba(255, 255, 255, 0.015); border-left: 1px solid rgba(255, 255, 255, 0.04)"
        >
          <!-- Tabs -->
          <div class="relative flex shrink-0 px-4" style="border-bottom: 1px solid rgba(255, 255, 255, 0.04)">
            <button
              class="relative border-0 bg-transparent px-4 py-3 text-[12px] font-semibold tracking-wider transition-colors"
              :class="desktopTab === 'chapters' ? 'text-(--accent)' : 'text-(--t3) hover:text-(--t2)'"
              @click="desktopTab = 'chapters'"
            >
              {{ t('player.tracks') }}
              <span
                v-if="desktopTab === 'chapters'"
                class="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-(--accent)"
              />
            </button>
            <button
              class="relative border-0 bg-transparent px-4 py-3 text-[12px] font-semibold tracking-wider transition-colors"
              :class="desktopTab === 'bookmarks' ? 'text-(--accent)' : 'text-(--t3) hover:text-(--t2)'"
              @click="desktopTab = 'bookmarks'"
            >
              {{ t('player.bookmarksTab') }}
              <span
                v-if="desktopTab === 'bookmarks'"
                class="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-(--accent)"
              />
            </button>
          </div>

          <!-- Book progress bar -->
          <div v-if="lengthKnown" class="shrink-0 border-b border-white/[0.04] px-5 py-3">
            <div class="mb-1.5 flex items-center justify-between">
              <span class="text-[11px] text-(--t3)">{{ t('player.bookProgress') }}</span>
              <span class="text-[11px] font-semibold text-(--accent)">{{ Math.round(overallProgress) }}%</span>
            </div>
            <div class="h-[3px] w-full rounded-full" style="background: rgba(255, 255, 255, 0.04)">
              <div
                class="h-full rounded-full transition-all duration-300"
                style="background: linear-gradient(90deg, #ff8a00, #ffaa40)"
                :style="{ width: overallProgress + '%' }"
              />
            </div>
          </div>

          <!-- Chapters tab -->
          <TrackList v-if="desktopTab === 'chapters'" class="flex-1 p-2" />

          <!-- Bookmarks tab -->
          <div v-else class="flex-1 overflow-y-auto">
            <div v-if="bookmarks.length === 0" class="flex h-full items-center justify-center p-6">
              <div class="text-center">
                <IconBookmark :size="32" class="mx-auto mb-3 text-(--t3) opacity-30" />
                <p class="text-[13px] text-(--t3)">{{ t('player.noBookmarks') }}</p>
              </div>
            </div>
            <BookmarkList
              v-else
              class="p-2"
              :bookmarks="bookmarks"
              :chapter-of="chapterOfMark"
              :is-here="isMarkHere"
              :format-time="formatTime"
              @open="seekToBookmark"
              @note="editBookmark"
              @share="shareBookmark"
              @remove="deleteBookmark"
            />
          </div>
        </div>
      </div>

      <!-- ═══════════════════════════════════════════ -->
      <!-- PHONE: one column, two when it lies on its side -->
      <!-- ═══════════════════════════════════════════ -->
      <div
        class="safe-x split:hidden short:grid short:grid-cols-2 short:grid-rows-[auto_minmax(0,1fr)] flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <div class="safe-top short:col-span-2">
          <div class="short:py-0 flex items-center justify-between px-4 py-2">
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:text-(--t1)"
              :aria-label="t('player.minimizePlayer')"
              @click="closeFullscreen"
            >
              <IconChevronDown :size="24" />
            </button>
            <p
              class="min-w-0 flex-1 truncate px-3 text-center text-[10px] font-semibold tracking-widest text-(--t3) uppercase"
            >
              {{ t('nav.nowPlaying') }}
            </p>
            <button
              class="relative flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:text-(--t1)"
              :aria-label="t('player.bookmarksN', { n: bookmarks.length })"
              data-testid="open-bookmarks"
              @click="showBookmarks = true"
            >
              <IconBookmarks :size="22" />
              <span
                v-if="bookmarks.length"
                class="absolute top-0.5 right-0 min-w-4 rounded-full bg-(--accent) px-1 text-center text-[10px] leading-4 font-bold text-(--bg)"
              >
                {{ bookmarks.length }}
              </span>
            </button>
          </div>
        </div>

        <!-- The cover, or the chapters in its place -->
        <div class="flex min-h-0 min-w-0 flex-1 flex-col items-center px-4">
          <TrackList v-if="showTrackList" class="min-h-0 w-full flex-1" @touchstart.stop @touchend.stop />
          <div v-else class="flex min-h-0 w-full flex-1 overflow-y-auto">
            <div class="m-auto flex w-full max-w-[400px] flex-col items-center">
              <div class="relative">
                <div
                  class="short:h-[40vh] aspect-square h-[min(240px,30vh)] overflow-hidden rounded-2xl"
                  style="box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6)"
                >
                  <img
                    v-if="coverSrc && !coverError"
                    :src="coverSrc"
                    alt=""
                    class="h-full w-full object-cover"
                    @error="coverError = true"
                  />
                  <div
                    v-else
                    class="flex h-full w-full items-center justify-center"
                    style="background: linear-gradient(135deg, rgba(232, 146, 58, 0.15), rgba(232, 146, 58, 0.05))"
                  >
                    <IconMusic :size="48" class="text-(--t3)" />
                  </div>
                </div>
                <!-- Playing indicator dot -->
                <div
                  v-if="isPlaying"
                  class="absolute -top-1.5 -right-1.5 h-6 w-6 rounded-full border-2 border-[#0d0d16]"
                  style="background: var(--accent); box-shadow: 0 0 12px rgba(255, 138, 0, 0.4)"
                >
                  <div class="flex h-full w-full items-center justify-center">
                    <div class="h-1.5 w-1.5 rounded-full bg-white" />
                  </div>
                </div>
              </div>

              <div class="short:mt-3 mt-7 w-full text-center">
                <p class="truncate text-[18px] font-bold text-(--t1)">
                  {{ currentBook.title }}
                </p>
                <p v-if="tracks.length > 1" class="mt-1 truncate text-[14px] text-(--t2)" data-testid="chapter-name">
                  {{ trackNameAt(currentTrackIndex) || '\u00a0' }}
                </p>
                <p class="mt-1 flex items-center justify-center gap-2 text-[13px] text-(--t3)">
                  <span class="truncate">{{ currentBook.author }}</span>
                  <span v-if="tracks.length > 1" class="shrink-0">
                    <template v-if="currentBook.author">· </template>{{ trackLabel }}
                  </span>
                  <span
                    v-if="playingOffline"
                    class="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                    style="box-shadow: 0 0 6px rgba(52, 211, 153, 0.5)"
                  />
                </p>
              </div>
            </div>
          </div>
          <PlaybackError class="mt-2 shrink-0" />
        </div>

        <div class="short:self-center min-w-0">
          <!-- Seek bar -->
          <div class="short:px-4 short:pt-0 px-6 pt-4">
            <div class="seek-bar-container" style="height: 24px">
              <div class="seek-bar-fill" :style="{ width: seekPercent + '%' }" style="height: 6px" />
              <input
                type="range"
                class="seek-bar-input"
                min="0"
                :max="duration || 0"
                step="0.1"
                :value="seekPreview !== null ? seekPreview : currentTime"
                style="height: 44px"
                @input="onSeekInput"
                @change="onSeekChange"
              />
            </div>
            <div class="mt-1 flex justify-between text-[11px] text-(--t2) tabular-nums">
              <span>{{ formatTime(seekPreview !== null ? seekPreview : currentTime) }}</span>
              <span>{{ remainingTime }}</span>
            </div>
          </div>

          <!-- Main controls -->
          <div class="short:gap-2 short:py-2 flex items-center justify-center gap-4 px-4 py-4">
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              :aria-label="t('player.prevTrack')"
              :disabled="!!chapterMissing"
              @click="prevTrack"
            >
              <IconSkipBack :size="22" />
            </button>
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              style="background: rgba(255, 255, 255, 0.06)"
              :aria-label="t('player.back15')"
              :disabled="!!chapterMissing"
              @click="skipBackward()"
            >
              <IconRewind15 :size="22" />
            </button>
            <button
              class="flex h-16 w-16 items-center justify-center rounded-full border-0 transition-all"
              style="background: var(--gradient-accent); box-shadow: 0 4px 24px var(--accent-glow)"
              :aria-label="playAction"
              :disabled="isLoading"
              @click="togglePlay"
            >
              <div v-if="isLoading" class="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              <component :is="isPlaying ? IconPause : IconPlay" v-else :size="24" style="color: #fff" />
            </button>
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              style="background: rgba(255, 255, 255, 0.06)"
              :aria-label="t('player.forward30')"
              :disabled="!!chapterMissing"
              @click="skipForward(30)"
            >
              <IconForward30 :size="22" />
            </button>
            <button
              class="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-(--t2) transition-colors hover:text-(--t1) disabled:opacity-30"
              :aria-label="t('player.nextTrack')"
              :disabled="!!chapterMissing"
              @click="nextTrack"
            >
              <IconSkipForward :size="22" />
            </button>
          </div>

          <!-- Secondary controls: speed, sleep, bookmark, car mode -->
          <div class="short:gap-0 short:px-2 short:pb-0 relative flex items-center justify-center gap-2 px-4 pb-2">
            <button
              class="flex min-h-11 min-w-16 cursor-pointer flex-col items-center justify-center gap-0.5 border-0 bg-transparent px-2 transition-colors"
              :class="playbackRate !== 1 ? 'text-(--accent)' : 'text-(--t2) hover:text-(--t1)'"
              :aria-expanded="menu === 'speed'"
              data-testid="speed-button"
              @click="toggleMenu('speed')"
            >
              <IconSpeed :size="18" />
              <span class="text-[10px] font-semibold">{{ playbackRate }}x</span>
            </button>
            <button
              class="flex min-h-11 min-w-16 cursor-pointer flex-col items-center justify-center gap-0.5 border-0 bg-transparent px-2 transition-colors"
              :class="sleepTimer !== null ? 'text-(--accent)' : 'text-(--t2) hover:text-(--t1)'"
              :aria-label="t('player.sleepTimer')"
              :aria-expanded="menu === 'sleep'"
              data-testid="sleep-button"
              @click="toggleMenu('sleep')"
            >
              <IconMoon :size="18" />
              <span class="text-[10px] font-semibold">{{ sleepLabel }}</span>
            </button>
            <button
              class="flex min-h-11 min-w-16 cursor-pointer flex-col items-center justify-center gap-0.5 border-0 bg-transparent px-2 text-(--t2) transition-colors hover:text-(--t1)"
              :aria-label="t('player.addBookmark')"
              data-testid="add-bookmark"
              :disabled="isLoading || !!chapterMissing"
              @click="addHere"
            >
              <component
                :is="justMarked ? IconBookmarkFilled : IconBookmark"
                :size="18"
                :class="{ 'icon-pop text-(--accent)': justMarked }"
              />
              <span class="text-[10px] font-semibold">{{ t('player.bookmarkLabel') }}</span>
            </button>
            <button
              class="flex min-h-11 min-w-16 cursor-pointer flex-col items-center justify-center gap-0.5 border-0 bg-transparent px-2 text-(--t2) transition-colors hover:text-(--t1)"
              :aria-label="t('player.carMode')"
              data-testid="car-mode"
              @click="openCarMode"
            >
              <IconCar :size="18" />
              <span class="text-[10px] font-semibold">{{ t('player.carMode') }}</span>
            </button>
            <SpeedControl v-if="menu === 'speed'" class="player-menu" @close="closeMenu" />
            <SleepMenu v-else-if="menu === 'sleep'" class="player-menu" @close="closeMenu" />
          </div>

          <div class="safe-bottom short:border-t-0 border-t border-(--border)">
            <button
              class="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1 border-0 bg-transparent text-[11px] font-medium text-(--t2) transition-colors hover:text-(--t1)"
              data-testid="toggle-tracks"
              @click="showTrackList = !showTrackList"
            >
              <IconChevronUp :size="14" :class="showTrackList ? 'rotate-180' : ''" class="transition-transform" />
              {{ showTrackList ? t('player.hideTracks') : t('player.showTracks') }}
            </button>
          </div>
        </div>
      </div>

      <BottomSheet :open="showBookmarks" :label="t('player.bookmarksTab')" @close="closeBookmarks">
        <div class="flex items-center justify-between px-3 pb-2">
          <h2 class="m-0 text-[16px] font-bold text-(--t1)">{{ t('player.bookmarksTab') }}</h2>
          <button
            class="btn btn-ghost min-h-11 tabular-nums"
            :aria-label="t('player.addBookmark')"
            :disabled="isLoading || !!chapterMissing"
            @click="addHere"
          >
            <IconPlus :size="16" />
            {{ formatTime(currentTime) }}
          </button>
        </div>
        <p v-if="!bookmarks.length" class="px-3 py-8 text-center text-[13px] text-(--t3)">
          {{ t('player.noBookmarks') }}
        </p>
        <BookmarkList
          v-else
          class="max-h-[60vh] overflow-y-auto"
          :bookmarks="bookmarks"
          :chapter-of="chapterOfMark"
          :is-here="isMarkHere"
          :format-time="formatTime"
          @open="seekToBookmark"
          @note="editBookmark"
          @share="shareBookmark"
          @remove="deleteBookmark"
        />
      </BottomSheet>

      <!-- A tap outside the menu closes it -->
      <div v-if="menu" class="fixed inset-0 z-[9]" @click="closeMenu" />
    </div>
  </transition>
</template>

<style scoped>
.player-menu {
  position: absolute;
  bottom: 100%;
  left: 50%;
  z-index: 10;
  margin-bottom: 8px;
  transform: translateX(-50%);
}
</style>
