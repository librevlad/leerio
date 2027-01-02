import { ref } from 'vue'

export interface ToastAction {
  label: string
  run: () => void
}

interface Toast {
  id: number
  message: string
  type: 'success' | 'error' | 'info' | 'warning'
  action?: ToastAction
}

const toasts = ref<Toast[]>([])
let nextId = 0

function add(message: string, type: Toast['type'] = 'info', action?: ToastAction) {
  const id = nextId++
  toasts.value.push(action ? { id, message, type, action } : { id, message, type })
  setTimeout(() => remove(id), action ? 6000 : 3000)
  return id
}

function remove(id: number) {
  toasts.value = toasts.value.filter((t) => t.id !== id)
}

export function useToast() {
  return {
    toasts,
    add,
    remove,
    success: (msg: string, action?: ToastAction) => add(msg, 'success', action),
    error: (msg: string, action?: ToastAction) => add(msg, 'error', action),
    info: (msg: string) => add(msg, 'info'),
    warning: (msg: string) => add(msg, 'warning'),
  }
}
