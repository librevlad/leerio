import { onScopeDispose, ref, watch } from 'vue'

/** Sheets and dialogs on screen: what floats stands clear of them */
export const openSheets = ref(0)

/** The component is such a sheet while `open` says so */
export function useOpenSheet(open: () => boolean) {
  let counted = false
  const count = (now: boolean) => {
    if (now !== counted) openSheets.value += now ? 1 : -1
    counted = now
  }
  watch(open, count, { immediate: true })
  onScopeDispose(() => count(false))
}

/** What floats at the bottom of the screen, from the bottom up: the tabs, the mini player, "+", messages */
const BUTTON = 52
const GAP = 12

const button = (player: boolean) => (player ? 130 : 80)
const aboveSystemBar = (px: number) => `calc(${px}px + var(--safe-bottom))`

/** Bottom of the "+" */
export const buttonBottom = (player: boolean) => aboveSystemBar(button(player))
/** Bottom of what stands on the "+": its menu, messages */
export const aboveButton = (player: boolean) => aboveSystemBar(button(player) + BUTTON + GAP)
