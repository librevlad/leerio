// ── User types ──────────────────────────────────────────────────────────────

export interface User {
  user_id: string
  email: string
  name: string
  picture: string
  role: 'admin' | 'user'
  plan?: 'free' | 'premium'
  has_password?: boolean
}

export type BookStatusValue = 'want_to_read' | 'reading' | 'paused' | 'done' | 'rejected'

// ── Book types ──────────────────────────────────────────────────────────────

export interface Book {
  id: string
  /** The same on any server, unlike the number (utils/bookNumbers) */
  key?: string
  folder: string
  category: string
  author: string
  title: string
  reader: string
  path: string
  progress: number
  tags: string[]
  note: string
  language?: string
  has_cover?: boolean
  description?: string
  rating?: number
  book_status?: BookStatusValue
  is_owned?: boolean
  // Detail fields
  size_mb?: number
  mp3_count?: number
  duration_hours?: number | null
  duration_fmt?: string
  timeline?: HistoryEntry[]
  // Personal book fields
  is_personal?: boolean
  source?: 'upload' | 'tts'
  slug?: string
  created_at?: string
}

export interface SimilarBook extends Book {
  score: number
}

// ── History types ───────────────────────────────────────────────────────────

export interface HistoryEntry {
  id: number
  ts: string
  action: string
  book: string
  detail: string
  rating: number
  action_label: string
  action_style?: string
  book_id?: string | null
}

// ── Dashboard types ─────────────────────────────────────────────────────────

export interface ActiveBook {
  id: string
  title: string
  author: string
  list: string
  progress: number
  book_status?: string
  has_cover?: boolean
  category?: string
  duration_hours?: number
  current_chapter?: number
  total_chapters?: number
}

export interface NowPlaying {
  book_id: string
  title: string
  author: string
  cover_id: string
  progress: number
  current_track: number
  current_time: number
}

export interface DashboardData {
  total_books: number
  total_done: number
  total_hours: number
  active_count: number
  active_books: ActiveBook[]
  now_playing: NowPlaying | null
  recent: HistoryEntry[]
  heatmap: Record<string, number>
  quote: Quote | null
  this_year_done: number
  yearly_goal: number
  category_counts: Record<string, number>
}

export interface ShelfBook {
  id: string
  title: string
  author: string
  category: string
  has_cover?: boolean
  progress: number
  book_status?: BookStatusValue | null
}

export interface ShelfData {
  category: string
  count: number
  books: ShelfBook[]
}

export interface Velocity {
  total: number
  span_days?: number
  avg_per_month?: number
  best_month?: string
  best_month_count?: number
  this_year?: number
  recent_90d?: number
  recent_pace?: number
}

// ── Analytics types ─────────────────────────────────────────────────────────

export interface AnalyticsData {
  total_books: number
  total_done: number
  category_counts: Record<string, number>
  done_by_category: Record<string, number>
  monthly_trend: [string, number][]
  rating_distribution: Record<string, number>
  velocity: Velocity
  heatmap: Record<string, number>
  top_authors: { author: string; count: number }[]
}

export interface Achievement {
  icon: string
  name: string
  desc: string
}

// ── Audio / Playback types ──────────────────────────────────────────────────

export interface Track {
  index: number
  filename: string
  path: string
  duration: number
  size_bytes?: number
  url?: string // Direct MP3 URL for external sources (e.g. archive.org)
}

/** What the listener corrects in a book of the server. Without `reader` the one it has stays */
export interface BookDetails {
  title: string
  author: string
  reader?: string
}

export interface TrackList {
  book_id: string
  count: number
  tracks: Track[]
  /** Of the listener's own book: numbers of the `tracks` in the order they chose, and the names they gave */
  chapters?: { track: number; filename: string }[]
}

export interface Spot {
  track_index: number
  position: number
  filename?: string
  updated?: string | null
  /** From the server, of the listener's own book: the number in the order they chose */
  chapter?: number
}

export interface PlaybackPosition extends Spot {
  /** The book was listened to the end; kept on this device */
  finished?: boolean
  /** The place this one took over from, and the seconds listened since */
  former?: (Spot & { heard?: number }) | null
  /** The time of the place of the server this one goes on from */
  seen?: string | null
  /** `updated` of the place the server took last */
  sent?: string | null
  /** The same for the edition */
  editionSeen?: string | null
  /** Seconds listened since then */
  heard?: number
  /** Whose place it is: the same as long as one device goes on */
  by?: string
  /** The clock of the server as it answered */
  now?: string
}

// ── Bookmark types ─────────────────────────────────────────────────────────

/** A version of a record, as the server names it: the time and a mark. Earlier versions of the app kept the time, ms */
export type Version = string | number

/** How a record kept here stands with the server */
export interface Synced<Content = unknown> {
  /** The content as both sides last had it */
  base?: Content
  /** The server's version of that: what is there now came after it, or from an old copy of the database */
  seen?: Version
  /** The versions before that one, oldest first */
  past?: Version[]
  /** Sent under this mark, `from` being here at the time, and whether the server has it is not known yet */
  sent?: { mark: string; value?: Content; from?: Content }
  /** When it was changed here, ms */
  at?: number
}

/** An entry of a list kept both here and on the server */
export interface SyncedEntry<Content = unknown> extends Synced<Content> {
  id: number
  /** The same on every device and server; absent in entries of earlier versions that were never sent */
  uid?: string
  /** Deleted here, waiting for the server to confirm */
  deleted?: boolean
}

/** `Content` is its note */
export interface Bookmark extends SyncedEntry<string> {
  /** The number of its chapter on the device that made it: see `marksIn` */
  track: number
  /** The file of the chapter in a folder or an uploaded book. Absent in bookmarks of earlier versions; null: it is not known here */
  filename?: string | null
  /** The server has had that name: the one it has now is as good */
  told?: boolean
  time: number
  note: string
  ts: string
}

// ── Other types ─────────────────────────────────────────────────────────────

/** What a listener keeps about a book: one of each for a book */
export interface BookRecords {
  statuses: string
  notes: string
  tags: string[]
  ratings: number
  /** Percent */
  progress: number
}

export interface Quote extends SyncedEntry<string> {
  text: string
  book: string
  author: string
  ts: string
  /** Absent in quotes of earlier versions, and in those of a book kept on another device */
  bookId?: string
  /** The book as the server has it */
  link?: string
}

/** Books of the catalog only: the server does not know those kept on the device */
export interface CollectionContent {
  name: string
  description: string
  books: string[]
}

export interface Collection extends SyncedEntry<CollectionContent> {
  name: string
  books: string[]
  description: string
  created: string
}

/** A record as the server has it; no `value` — deleted, no `rev` — written by an earlier version */
export interface ServerRecord<T = unknown> {
  value?: T
  rev?: string
  updated?: string | null
  deleted?: boolean
  /** The versions before `rev`, oldest first; `trimmed` — the oldest ones may be missing */
  history?: string[]
  trimmed?: boolean
}

/** Everything the server keeps about books, as it is at one moment */
export interface ServerRecords {
  /** The name of its database: another one knows none of the versions */
  server: string
  now: string
  records: Record<string, Record<string, ServerRecord>>
  /** Book → when its place was saved */
  places: Record<string, string>
  /** Books whose place was deleted */
  gone?: string[]
}

export interface RecordWrite {
  kind: string
  key: string
  /** The version it takes the place of; null — there is none */
  expected: string | null
  mark: string
  /** null deletes */
  value: unknown
}

/** `conflict`: another version is there by now. `refused`: there can be no such record on the server */
export interface WriteAnswer {
  rev?: string
  value?: unknown
  conflict?: boolean
  refused?: boolean
}

export interface SessionStats {
  total_hours: number
  today_min: number
  week_hours: number
  peak_hour: number | null
}

export interface Category {
  id: number
  name: string
  color: string
  gradient: string
  sort_order: number
}

export interface Constants {
  categories: Category[]
  status_style: Record<string, string>
  action_styles: Record<string, string>
  action_labels: Record<string, string>
  list_to_status: Record<string, string>
  label_to_folder: Record<string, string>
  folder_to_label: Record<string, string>
  /** The server can import from YouTube */
  youtube: boolean
}

// ── User Books & TTS types ────────────────────────────────────────────────

export interface UserBook {
  id: string
  slug: string
  title: string
  author: string
  reader: string
  source: 'upload' | 'tts' | 'cloud-sync'
  created_at: string
  is_personal: true
  has_cover: boolean
  mp3_count: number
  size_mb?: number
  duration_hours?: number | null
}

export interface TTSVoice {
  id: string
  name: string
  lang: string
  gender: 'male' | 'female' | 'neutral'
  engine: 'edge' | 'openai'
}

export interface TTSEngine {
  id: string
  name: string
  available: boolean
}

// ── Local Book types (device-only) ──────────────────────────────────────

export interface LocalTrack {
  index: number
  filename: string
  path: string // key of the audio in IndexedDB; it does not follow `index`
  duration: number
}

export interface LocalBook {
  id: string // "lb:{uuid}"
  title: string
  author: string
  tracks: LocalTrack[]
  coverDataUrl?: string
  addedAt: string
  /** Its copy on the server, for the account that uploaded it */
  cloudId?: string
  synced?: boolean // sent to the server, the id of the copy may have not come back
  namesakes?: string[] // books of its name the server had before it was sent: none of them is the copy
}

// ── Filesystem Book types (scanned from device) ─────────────────────────

/** A file as Leerio left it on the device */
export interface FileMark {
  size: number
  modified: number
}

export interface FsTrack {
  index: number
  filename: string
  path: string // relative to ExternalStorage, e.g. "Audiobooks/Author - Title/01.mp3"
  duration: number
  size?: number // at the last scan: tells the files of a folder apart when they get each other's names
  written?: FileMark // only when Leerio wrote the file; without it the file is the listener's own
}

export interface AudioEdition {
  id: string
  files: { path: string; size: number; modified: number }[]
}

export interface FsBookMeta {
  edition?: AudioEdition
  id: string // "fs:{folderName}"
  title: string
  author: string
  folderPath: string // relative to ExternalStorage, e.g. "Audiobooks/Author - Title"
  tracks: FsTrack[]
  sizeBytes: number
  /** Its copy on the server, for the account that uploaded it */
  cloudId?: string
  synced?: boolean // sent to the server, the id of the copy may have not come back
  namesakes?: string[] // books of its name the server had before it was sent: none of them is the copy
  addedAt: string
  coverUrl?: string // fetched from Open Library
  coverDataUrl?: string // chosen by the listener
}

export interface TTSJob {
  id: string
  title: string
  author: string
  voice: string
  slug: string
  status: 'processing' | 'done' | 'error'
  progress: number
  total_chapters: number
  done_chapters: number
  error: string | null
  /** There was nothing to say in the document */
  no_text?: boolean
  created_at: string
}

// ── YouTube types ────────────────────────────────────────────────────
export interface YouTubeChapter {
  title: string
  start: number
  end: number
}

export interface YouTubeResolveResult {
  video_id: string
  title: string
  author: string
  duration: number
  thumbnail: string
  chapters: YouTubeChapter[]
}
