// stagedUpload.ts - Wire types for uploads staged through object storage.
// Large files go browser -> bucket -> server so they skip the slow tunnel to the server.

// Below this size the direct upload is fast enough and saves the extra round trips.
export const STAGED_UPLOAD_MIN_BYTES = 5 * 1024 * 1024
// A single presigned PUT is capped at 5 GiB; bigger files fall back to the direct upload.
export const STAGED_UPLOAD_MAX_BYTES = 5 * 1024 * 1024 * 1024

export type UploadTicketResponse =
  | { mode: 'direct' }
  | { mode: 'staged'; ticket: string; url: string }

export type StagedUploadStatus =
  | { state: 'receiving'; loaded: number; total: number }
  | { state: 'done'; name: string }
  | { state: 'failed'; error: string; message: string }
