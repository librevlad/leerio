const last = new Map<string, Promise<unknown>>()

/** One at a time under `name`: among all windows where the browser can, otherwise within this one */
export function exclusive<T>(name: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (navigator.locks) return navigator.locks.request(name, { signal }, work) as Promise<T>
  const result = (last.get(name) ?? Promise.resolve()).then(work)
  last.set(
    name,
    result.catch(() => {}),
  )
  return result
}
