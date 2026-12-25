import { ref } from 'vue'

/** Sheets on screen: what floats stands clear of them */
export const openSheets = ref(0)

/** What floats at the bottom of the screen, from the bottom up: the tabs, the mini player, "+", messages */
const BUTTON = 52
const GAP = 12

const button = (player: boolean) => (player ? 130 : 80)
const aboveSystemBar = (px: number) => `calc(${px}px + var(--safe-bottom))`

/** Bottom of the "+" */
export const buttonBottom = (player: boolean) => aboveSystemBar(button(player))
/** Bottom of what stands on the "+": its menu, messages */
export const aboveButton = (player: boolean) => aboveSystemBar(button(player) + BUTTON + GAP)
