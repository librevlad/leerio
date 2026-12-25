import { vi } from 'vitest'
import { recordsServer } from './recordsServer'

/** The records of one person on the server; what is asked of it can be counted and made to fail */
export function fakeServer(name?: string) {
  const server = recordsServer(name)
  const { getRecords, writeRecords, getFreshBooks } = server.api
  const api = {
    getRecords: vi.fn(getRecords),
    writeRecords: vi.fn(writeRecords),
    getFreshBooks: vi.fn(getFreshBooks),
  }
  return Object.assign(Object.create(server) as Omit<typeof server, 'api'>, { api })
}
