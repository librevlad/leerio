<script setup lang="ts">
import { ref, nextTick, onMounted, onUnmounted, watch } from 'vue'

const props = defineProps<{ open: boolean; label: string }>()
const emit = defineEmits<{ close: [] }>()

const sheetRef = ref<HTMLElement>()
let previousFocus: HTMLElement | null = null

let pullStart = 0
function endPull(e: TouchEvent) {
  if ((e.changedTouches[0]?.clientY ?? 0) - pullStart > 60) emit('close')
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      previousFocus = document.activeElement as HTMLElement
      nextTick(() => {
        if (!sheetRef.value?.contains(document.activeElement)) sheetRef.value?.focus()
      })
    } else {
      previousFocus?.focus()
    }
  },
)

onMounted(() => document.addEventListener('keydown', handleKeydown))

onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">
    <transition name="sheet">
      <div v-if="open" class="fixed inset-0 z-[110]">
        <!-- Backdrop -->
        <div class="absolute inset-0 bg-black/50 backdrop-blur-sm" @click="$emit('close')" />

        <!-- Sheet -->
        <div
          ref="sheetRef"
          role="dialog"
          aria-modal="true"
          :aria-label="label"
          tabindex="-1"
          class="absolute right-0 bottom-0 left-0 mx-auto max-h-[90dvh] max-w-xl overflow-y-auto rounded-t-2xl border-t border-(--border) outline-none"
          style="background: var(--card-solid)"
        >
          <!-- Handle -->
          <div
            class="flex touch-none justify-center py-3"
            @touchstart="pullStart = $event.touches[0]?.clientY ?? 0"
            @touchend="endPull"
          >
            <div class="h-1 w-10 rounded-full bg-white/15" />
          </div>

          <!-- Content -->
          <div class="px-2 pb-[calc(1rem+var(--safe-bottom))]">
            <slot />
          </div>
        </div>
      </div>
    </transition>
  </Teleport>
</template>
