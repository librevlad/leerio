/** idb-keyval over memory. Like IndexedDB, it hands out copies, keeps a key's type and refuses reactive proxies. */
type Store = Map<IDBValidKey, unknown>
// On globalThis: a database outlives vi.resetModules(), as it outlives a restart of the app
const holder = globalThis as { __idbMemory?: Map<string, Store> }
const stores = (holder.__idbMemory ??= new Map<string, Store>())
const copy = structuredClone

/** Before each write: a test stops the app here (a promise that never resolves) or makes the storage slow */
export const storage: { beforeWrite?: () => Promise<unknown> | void } = ((
  globalThis as { __idbMemoryHooks?: object }
).__idbMemoryHooks ??= {})

export function createStore(name: string): Store {
  if (!stores.has(name)) stores.set(name, new Map())
  return stores.get(name)!
}
export const get = async (key: IDBValidKey, store: Store) => copy(store.get(key))
export const set = async (key: IDBValidKey, value: unknown, store: Store) => {
  const row = copy(value)
  await storage.beforeWrite?.()
  store.set(key, row)
}
export const setMany = async (rows: [IDBValidKey, unknown][], store: Store) =>
  rows.forEach(([key, value]) => store.set(key, copy(value)))
export const del = async (key: IDBValidKey, store: Store) => {
  await storage.beforeWrite?.()
  store.delete(key)
}
export const keys = async (store: Store) => [...store.keys()]
export const entries = async (store: Store) => [...store].map(([key, value]) => [key, copy(value)])
export const clearAll = () => stores.forEach((store) => store.clear())

/** The storage of another device: `use` puts it in place of the one that is there, and gives that one back */
export function anotherDevice() {
  let kept = new Map<string, Store>()
  return {
    async use<T>(work: () => Promise<T>): Promise<T> {
      const swap = () => {
        const here = new Map([...stores].map(([name, store]) => [name, new Map(store)]))
        clearAll()
        for (const [name, rows] of kept) rows.forEach((value, key) => createStore(name).set(key, value))
        kept = here
      }
      swap()
      try {
        return await work()
      } finally {
        swap()
      }
    },
  }
}
