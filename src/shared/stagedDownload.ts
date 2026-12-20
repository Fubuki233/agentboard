// stagedDownload.ts - Wire types for downloads staged through object storage.
// Large files go server -> bucket -> browser so they skip the slow tunnel from the server.

// Below this size the direct download is fast enough and saves the extra round trips.
export const STAGED_DOWNLOAD_MIN_BYTES = 5 * 1024 * 1024
// Multipart upload uses 5 MiB parts (up to 10,000 parts ~= 48.8 GiB); cap safely below that.
export const STAGED_DOWNLOAD_MAX_BYTES = 45 * 1024 * 1024 * 1024

export type DownloadTicketResponse =
  | { mode: 'direct' }
  | { mode: 'staged'; ticket: string; name: string; size: number }

export type StagedDownloadStatus =
  | { state: 'preparing'; loaded: number; total: number }
  | { state: 'ready'; name: string; url: string }
  | { state: 'failed'; error: string; message: string }
