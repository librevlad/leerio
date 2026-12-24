/** idb-keyval over memory. Like IndexedDB, it hands out copies and keeps a key's type. */
type Store = Map<IDBValidKey, unknown>
// On globalThis: a database outlives vi.resetModules(), as it outlives a restart of the app
const holder = globalThis as { __idbMemory?: Map<string, Store> }
const stores = (holder.__idbMemory ??= new Map<string, Store>())
const copy = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

export function createStore(name: string): Store {
  if (!stores.has(name)) stores.set(name, new Map())
  return stores.get(name)!
}
export const get = async (key: IDBValidKey, store: Store) => copy(store.get(key))
export const set = async (key: IDBValidKey, value: unknown, store: Store) => void store.set(key, copy(value))
export const setMany = async (rows: [IDBValidKey, unknown][], store: Store) =>
  rows.forEach(([key, value]) => store.set(key, copy(value)))
export const del = async (key: IDBValidKey, store: Store) => void store.delete(key)
export const keys = async (store: Store) => [...store.keys()]
export const entries = async (store: Store) => [...store].map(([key, value]) => [key, copy(value)])
export const clearAll = () => stores.forEach((store) => store.clear())
