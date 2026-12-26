/** Centralized localStorage key names to prevent typos and ease refactoring. */
export const STORAGE = {
  USER: 'leerio_user',
  /** Whose data is in place: user id, '' for a guest */
  DATA_OWNER: 'leerio_data_owner',
  DATA_OWNER_NOW: 'leerio_data_owner_now',
  /** Their address: on a new server the same person gets another id */
  DATA_EMAIL: 'leerio_data_email',
  /** The server whose numbers of books the data goes by */
  SERVER: 'leerio_server',
  /** Changes when the numbers of books that are here begin to mean other books */
  NUMBERING: 'leerio_numbering',
  /** Set while data of one person is being replaced with another's: whose is being put in */
  DATA_SWITCH: 'leerio_data_switch',
  /** Signed out on this device; the server has not heard it yet, so its cookie means nothing */
  SIGNED_OUT: 'leerio_signed_out',
  ONBOARDED: 'leerio_onboarded',
  PLAYBACK_RATE: 'leerio_playback_rate',
  BOOK_RATE_PREFIX: 'leerio_book_rate_',
  SMART_REWIND: 'leerio_smart_rewind',
  USAGE_ANALYTICS: 'leerio_usage_analytics',
  ONLINE_COVERS: 'leerio_online_covers',
  AUDIO_FOCUS: 'leerio_audio_focus',
  NATIVE_PLAYBACK: 'leerio_native_playback',
  VOLUME: 'leerio_volume',
  LOCALE: 'leerio_locale',
  OFFLINE_QUEUE: 'leerio_offline_queue',
  LIBRARY_SORT: 'leerio_library_sort',
  LOCAL_BOOKS: 'leerio_local_books',
  FS_BOOKS: 'leerio_fs_books',
  PWA_DISMISSED: 'pwa-install-dismissed',
  APK_DISMISSED: 'apk-prompt-dismissed',
  UPGRADE_DISMISSED: 'upgrade-banner-dismissed',
  /** Dynamic: append book ID */
  POSITION_PREFIX: 'leerio_pos_',
  CACHE_PREFIX: 'leerio_cache_',
  LAST_PLAYED: 'leerio_last_played',
  CATEGORIES: 'leerio_categories',
  COVER_CACHE: 'leerio_cover_cache',
  /** Leerio Pro: last answer from Google Play — { active, offers } */
  PRO: 'leerio_pro',
  /** Books in the user's cloud bucket: the last library.json, shown offline */
  CLOUD_BOOKS: 'leerio_cloud_books',
  CLOUD_PENDING: 'leerio_cloud_pending',
} as const
