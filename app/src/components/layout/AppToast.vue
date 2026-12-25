<script setup lang="ts">
import { computed } from 'vue'
import { usePlayer } from '../../composables/usePlayer'
import { useToast, type ToastAction } from '../../composables/useToast'
import { aboveButton, openSheets } from '../../utils/floating'

/** At the top, clear of the controls at the bottom */
const props = defineProps<{ top?: boolean }>()

const { toasts, remove } = useToast()
const { isFullscreen, isPlayerVisible } = usePlayer()
const atTop = computed(() => props.top || isFullscreen.value || openSheets.value > 0)

function runAction(id: number, action: ToastAction) {
  action.run()
  remove(id)
}

const colorMap: Record<string, string> = {
  success: 'border-(--success)/20',
  error: 'border-(--error)/20',
  info: 'border-(--info)/20',
  warning: 'border-(--warning)/20',
}
</script>

<template>
  <div
    class="pointer-events-none fixed z-[210] flex max-w-sm flex-col gap-2.5 md:ml-auto"
    :class="
      atTop
        ? 'split:top-auto split:right-5 split:bottom-5 split:left-auto short:right-auto top-[calc(var(--safe-top)+64px)] right-4 left-4'
        : 'right-4 left-4 md:left-auto'
    "
    :style="atTop ? undefined : { bottom: aboveButton(isPlayerVisible) }"
  >
    <TransitionGroup name="toast">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="pointer-events-auto flex cursor-pointer items-center rounded-2xl border px-4 py-3 backdrop-blur-xl"
        :class="colorMap[toast.type] || colorMap.info"
        style="
          background: rgba(17, 17, 25, 0.9);
          box-shadow:
            0 12px 40px rgba(0, 0, 0, 0.5),
            0 0 0 1px rgba(255, 255, 255, 0.05);
        "
        @click="remove(toast.id)"
      >
        <p class="m-0 min-w-0 text-[13px] font-medium break-words text-(--t1)">{{ toast.message }}</p>
        <button
          v-if="toast.action"
          class="-my-2 ml-auto min-h-11 shrink-0 cursor-pointer border-0 bg-transparent px-2 text-[13px] font-bold text-(--accent)"
          @click.stop="runAction(toast.id, toast.action)"
        >
          {{ toast.action.label }}
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
