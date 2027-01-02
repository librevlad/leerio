import { ref } from 'vue'
import { api } from '@/api'
import type { BookDetails, Track, UserBook, TTSJob } from '@/types'
import { ApiError } from '@/utils/apiError'
import { coverFile } from '@/utils/cover'
import type { LocalBookChanges } from './useLocalBooks'

const userBooks = ref<UserBook[]>([])
const ttsJobs = ref<TTSJob[]>([])
const loading = ref(false)
/** The server has told what it has at least once */
const loaded = ref(false)
/** Why the list is empty; null while there are books, or when there are really none */
const error = ref<unknown>(null)

export function useUserBooks() {
  // Server lists are best-effort: offline, as a guest or with the server down,
  // keep what we have — device-folder and local books must still render
  async function loadUserBooks() {
    loading.value = true
    try {
      userBooks.value = await api.getUserBooks()
      error.value = null
      loaded.value = true
    } catch (e) {
      error.value = userBooks.value.length ? null : e
    } finally {
      loading.value = false
    }
  }

  async function loadTTSJobs() {
    try {
      ttsJobs.value = await api.getTTSJobs()
    } catch {
      /* offline / guest */
    }
  }

  /** Resolves to the chapters as they are now, if they were asked about */
  async function editBook(id: string, details: BookDetails, changes: LocalBookChanges): Promise<Track[] | undefined> {
    const { coverDataUrl, chapters, removed } = changes
    // Waits for a connection, if there is none
    if (coverDataUrl === undefined && !chapters) return void (await api.updateUserBook(id, details))
    const form = new FormData()
    for (const [name, value] of Object.entries(details)) form.append(name, value)
    if (coverDataUrl) form.append('cover', coverFile(coverDataUrl))
    else if (coverDataUrl === '') form.append('no_cover', 'true')
    if (chapters) {
      const files = chapters.flatMap(({ file }) => file ?? [])
      const list = chapters.map(({ file, path, filename }) =>
        file ? { upload: files.indexOf(file), filename } : { path, filename },
      )
      form.append('changes', JSON.stringify({ chapters: list, removed }))
      for (const file of files) form.append('files', file)
    }
    return (await api.editUserBook(id, form)).tracks
  }

  async function deleteBook(slug: string) {
    await api.deleteUserBook(slug)
    userBooks.value = userBooks.value.filter((b) => b.slug !== slug)
  }

  function pollJob(jobId: string, callback: (job: TTSJob) => void, interval = 3000) {
    let asking = false
    const timer = setInterval(async () => {
      if (asking) return
      asking = true
      try {
        const job = await api.getTTSJob(jobId)
        callback(job)
        if (job.status === 'done' || job.status === 'error') {
          clearInterval(timer)
        }
      } catch (e) {
        // Out of reach is not ended: how it ended is still to be told
        if (e instanceof ApiError && e.status < 500) clearInterval(timer)
      } finally {
        asking = false
      }
    }, interval)
    return () => clearInterval(timer)
  }

  return {
    userBooks,
    ttsJobs,
    loading,
    loaded,
    error,
    loadUserBooks,
    loadTTSJobs,
    editBook,
    deleteBook,
    pollJob,
  }
}
