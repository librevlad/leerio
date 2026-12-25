import { onBeforeUnmount, onMounted, type Ref } from 'vue'

/** A tap anywhere else is about this element only: what is under the finger does not get it */
export function useTapOutside(element: Ref<HTMLElement | undefined>, close: () => void) {
  function onClick(e: MouseEvent) {
    if (!element.value || element.value.contains(e.target as Node)) return
    e.stopPropagation()
    e.preventDefault()
    close()
  }
  onMounted(() => document.addEventListener('click', onClick, { capture: true }))
  onBeforeUnmount(() => document.removeEventListener('click', onClick, { capture: true }))
}
