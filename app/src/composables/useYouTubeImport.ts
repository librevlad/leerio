import { ref } from 'vue'
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { api } from '../api'
import { smallCover } from '../utils/cover'
import { useLocalBooks } from './useLocalBooks'
import { useFileScanner } from './useFileScanner'
import i18n from '../i18n'
import { ApiError } from '../utils/apiError'
import { errorText } from '../utils/errorText'
import { bookFolderName } from '../utils/ebook'
import { deleteWritten, fileMark } from '../utils/writtenFiles'
import type { FsTrack, YouTubeChapter, YouTubeResolveResult } from '../types'

/** "Title (2)" when a folder "Title" is there: its files are not to be written over */
async function freeFolder(wanted: string): Promise<string> {
  const taken = (path: string) =>
    Filesystem.stat({ path, directory: Directory.ExternalStorage }).then(
      () => true,
      () => false,
    )
  let path = wanted
  for (let n = 2; await taken(path); n++) path = `${wanted} (${n})`
  return path
}

type Step = 'idle' | 'resolving' | 'resolved' | 'downloading' | 'splitting' | 'saving' | 'done' | 'error'

export function useYouTubeImport() {
  const step = ref<Step>('idle')
  const progress = ref(0)
  const title = ref('')
  const author = ref('')
  const duration = ref(0)
  const thumbnail = ref('')
  const chapters = ref<YouTubeChapter[]>([])
  const videoId = ref('')
  const errorMessage = ref('')
  const { addLocalBook } = useLocalBooks()

  let abortController: AbortController | null = null

  async function resolve(url: string) {
    step.value = 'resolving'
    progress.value = 0
    errorMessage.value = ''
    try {
      const result: YouTubeResolveResult = await api.youtubeResolve(url)
      videoId.value = result.video_id
      title.value = result.title
      author.value = result.author
      duration.value = result.duration
      thumbnail.value = result.thumbnail
      chapters.value = result.chapters
      step.value = 'resolved'
    } catch (e) {
      step.value = 'error'
      errorMessage.value = errorText(e, 'youtube')
    }
  }

  async function download(): Promise<Blob | null> {
    if (!videoId.value) {
      step.value = 'error'
      errorMessage.value = i18n.global.t('errors.video')
      return null
    }
    step.value = 'downloading'
    progress.value = 0
    abortController = new AbortController()

    try {
      const url = api.youtubeStreamUrl(videoId.value)
      const res = await fetch(url, {
        credentials: 'include',
        signal: abortController.signal,
      })
      if (!res.ok) throw new ApiError(res.status, 'Download failed')
      if (!res.body) throw new Error('No response body')

      const contentLength = Number(res.headers.get('content-length')) || 0
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let received = 0

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        received += value.length
        if (contentLength > 0) {
          progress.value = Math.round((received / contentLength) * 100)
        }
      }

      return new Blob(chunks as BlobPart[])
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        step.value = 'idle'
        return null
      }
      step.value = 'error'
      errorMessage.value = errorText(e, 'youtube')
      return null
    }
  }

  async function splitAudio(blob: Blob, chapterList: YouTubeChapter[]): Promise<File[]> {
    step.value = 'splitting'
    progress.value = 0

    let ffmpeg: InstanceType<typeof import('@ffmpeg/ffmpeg').FFmpeg> | null = null
    try {
      const { FFmpeg } = await import('@ffmpeg/ffmpeg')
      const { fetchFile } = await import('@ffmpeg/util')

      ffmpeg = new FFmpeg()
      await ffmpeg.load()

      const inputName = 'input.webm'
      const inputData = await fetchFile(blob)
      await ffmpeg.writeFile(inputName, inputData)

      const files: File[] = []

      for (let i = 0; i < chapterList.length; i++) {
        const ch = chapterList[i]!
        const chTitle = ch.title || `Chapter ${i + 1}`
        const outputName = `chapter-${String(i + 1).padStart(3, '0')}.webm`
        await ffmpeg.exec([
          '-i',
          inputName,
          '-ss',
          String(ch.start),
          '-to',
          String(ch.end),
          '-c:a',
          'copy',
          '-vn',
          '-y',
          outputName,
        ])
        const data = await ffmpeg.readFile(outputName)
        const fileBlob = new Blob([data as BlobPart], { type: 'audio/webm' })
        files.push(new File([fileBlob], chTitle, { type: 'audio/webm' }))
        progress.value = Math.round(((i + 1) / chapterList.length) * 100)
      }

      return files
    } catch (e) {
      step.value = 'error'
      errorMessage.value = errorText(e)
      return []
    } finally {
      ffmpeg?.terminate()
    }
  }

  function generateChapters(totalDuration: number, chunkSeconds: number): YouTubeChapter[] {
    if (!Number.isFinite(totalDuration) || !Number.isFinite(chunkSeconds) || totalDuration <= 0 || chunkSeconds <= 0)
      return []
    const result: YouTubeChapter[] = []
    let start = 0
    let i = 1
    while (start < totalDuration) {
      const end = Math.min(start + chunkSeconds, totalDuration)
      result.push({ title: `Глава ${i}`, start, end })
      start = end
      i++
    }
    return result
  }

  async function importFromYouTube(chunkMinutes?: number) {
    // Capture state at start — don't read from refs mid-operation
    const chapterList = chapters.value.length
      ? [...chapters.value]
      : generateChapters(duration.value, (chunkMinutes ?? 10) * 60)

    if (!chapterList.length) {
      step.value = 'error'
      errorMessage.value = i18n.global.t('errors.video')
      return
    }

    /** Chapters written for a book that is not in the library yet */
    let unsaved: { folderPath: string; tracks: FsTrack[] } | undefined
    try {
      const blob = await download()
      if (!blob) return

      const files = await splitAudio(blob, chapterList)
      if (!files.length) {
        // splitAudio already sets error state on failure
        if (step.value !== 'error') {
          step.value = 'error'
          errorMessage.value = i18n.global.t('errors.unknown')
        }
        return
      }

      step.value = 'saving'
      progress.value = 0

      if (Capacitor.isNativePlatform()) {
        // APK: save to filesystem as fs: book
        const { addFsBooks } = useFileScanner()
        const folderPath = await freeFolder(`Audiobooks/${bookFolderName('', title.value)}`)
        await Filesystem.mkdir({ path: folderPath, directory: Directory.ExternalStorage, recursive: true })

        // Write chapter files (chunked base64 to avoid stack overflow)
        const fsTracks: FsTrack[] = []
        unsaved = { folderPath, tracks: fsTracks }
        for (let i = 0; i < files.length; i++) {
          const file = files[i]!
          const arrayBuf = await file.arrayBuffer()
          const bytes = new Uint8Array(arrayBuf)
          let binary = ''
          const chunkSize = 8192
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            const chunk = bytes.subarray(offset, offset + chunkSize)
            binary += String.fromCharCode.apply(null, chunk as unknown as number[])
          }
          const base64 = btoa(binary)
          const path = `${folderPath}/${file.name}`
          try {
            await Filesystem.writeFile({ path, data: base64, directory: Directory.ExternalStorage })
          } finally {
            fsTracks.push({ index: i, filename: file.name, path, duration: 0, written: await fileMark(path) })
          }
          progress.value = Math.round(((i + 1) / files.length) * 100)
        }

        addFsBooks([
          {
            id: `fs:${folderPath.split('/').pop()}`,
            title: title.value,
            author: author.value,
            folderPath,
            tracks: fsTracks,
            sizeBytes: files.reduce((sum, f) => sum + f.size, 0),
            synced: false,
            addedAt: new Date().toISOString(),
          },
        ])
        unsaved = undefined
      } else {
        // Web fallback: save to IndexedDB as before
        let coverDataUrl: string | undefined
        if (thumbnail.value) {
          try {
            const resp = await fetch(thumbnail.value)
            coverDataUrl = await smallCover(await resp.blob())
          } catch {
            /* thumbnail fetch failed — skip cover */
          }
        }
        await addLocalBook(files, {
          title: title.value,
          author: author.value,
          coverDataUrl,
        })
      }

      step.value = 'done'
      progress.value = 100
    } catch (e) {
      if (unsaved) await deleteWritten(unsaved).catch(() => {})
      step.value = 'error'
      errorMessage.value = errorText(e)
    }
  }

  function cancel() {
    if (abortController) {
      abortController.abort()
      abortController = null
    }
    step.value = 'idle'
    progress.value = 0
  }

  function reset() {
    cancel()
    title.value = ''
    author.value = ''
    duration.value = 0
    thumbnail.value = ''
    chapters.value = []
    videoId.value = ''
    errorMessage.value = ''
  }

  return {
    step,
    progress,
    title,
    author,
    duration,
    thumbnail,
    chapters,
    videoId,
    errorMessage,
    resolve,
    download,
    importFromYouTube,
    splitAudio,
    cancel,
    reset,
    generateChapters,
  }
}
