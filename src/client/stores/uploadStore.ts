/**
 * uploadStore.ts - File uploads in flight, owned by the page rather than the file manager,
 * so closing the manager neither stops an upload nor hides its progress or failure.
 */
import { create } from 'zustand'
import {
  uploadFile,
  UploadTooLargeError,
  type CreatedEntryResult,
  type FileApiContext,
  type UploadConflictPolicy,
  type UploadPhase,
} from '../lib/fileManagerApi'

export interface UploadItem {
  id: number
  name: string
  // Optional relative display path (e.g. "docs/sub/a.txt") shown in the upload tray.
  displayName?: string
  sessionId: string
  parent: string
  loaded: number
  total: number
  phase: UploadPhase
  // Set once the upload fails; the row stays until dismissed.
  error?: string
  tooLarge?: boolean
}

type SettledListener = (item: UploadItem, error?: unknown) => void
type FolderChangedListener = (sessionId: string, parent: string) => void

interface UploadState {
  uploads: UploadItem[]
  // Open file managers show the rows themselves; the floating tray covers the rest.
  managerViews: number
  dismissUpload: (id: number) => void
  addManagerView: () => () => void
}

let nextId = 0
const settledListeners = new Set<SettledListener>()
const folderChangedListeners = new Set<FolderChangedListener>()

export const useUploadStore = create<UploadState>()((set) => ({
  uploads: [],
  managerViews: 0,
  dismissUpload: (id) => set((state) => ({ uploads: state.uploads.filter((item) => item.id !== id) })),
  addManagerView: () => {
    set((state) => ({ managerViews: state.managerViews + 1 }))
    let open = true
    return () => {
      if (!open) return
      open = false
      set((state) => ({ managerViews: state.managerViews - 1 }))
    }
  },
}))

function patch(id: number, change: Partial<UploadItem>): UploadItem | undefined {
  let updated: UploadItem | undefined
  useUploadStore.setState((state) => ({
    uploads: state.uploads.map((item) => {
      if (item.id !== id) return item
      updated = { ...item, ...change }
      return updated
    }),
  }))
  return updated
}

// Tells views (file manager, sidebar tree) to reload the folder an upload finished in.
export function subscribeUploadSettled(listener: SettledListener): () => void {
  settledListeners.add(listener)
  return () => { settledListeners.delete(listener) }
}

// Tells views to reload a folder after a subdirectory is created inside it (e.g. folder upload or user_uploads).
export function subscribeFolderChanged(listener: FolderChangedListener): () => void {
  folderChangedListeners.add(listener)
  return () => { folderChangedListeners.delete(listener) }
}

export function notifyFolderChanged(sessionId: string, parent: string): void {
  folderChangedListeners.forEach((listener) => listener(sessionId, parent))
}

export function reportUploadFailure(sessionId: string, parent: string, name: string, error: unknown): void {
  const id = ++nextId
  const failed: UploadItem = {
    id,
    name,
    sessionId,
    parent,
    loaded: 0,
    total: 0,
    phase: 'sending',
    error: error instanceof Error ? error.message : String(error),
    tooLarge: error instanceof UploadTooLargeError,
  }
  useUploadStore.setState((state) => ({ uploads: [...state.uploads, failed] }))
  settledListeners.forEach((listener) => listener(failed, error))
}

export interface StartUploadOptions {
  onConflict?: UploadConflictPolicy
  displayName?: string
}

// Resolves with the saved name/path when the file is in place; rejects with the upload's
// error, which also stays on the item so it is visible after the view that started it has closed.
export async function startUpload(
  ctx: FileApiContext,
  parent: string,
  file: File,
  options?: StartUploadOptions
): Promise<CreatedEntryResult> {
  const id = ++nextId
  const item: UploadItem = {
    id,
    name: file.name,
    displayName: options?.displayName,
    sessionId: ctx.sessionId,
    parent,
    loaded: 0,
    total: file.size,
    phase: 'sending',
  }
  useUploadStore.setState((state) => ({ uploads: [...state.uploads, item] }))
  let saved: CreatedEntryResult
  try {
    saved = await uploadFile(
      ctx,
      parent,
      file,
      (loaded, total, phase) => { patch(id, { loaded, total, phase }) },
      options?.onConflict ? { onConflict: options.onConflict } : undefined
    )
  } catch (error) {
    const failed = patch(id, {
      error: error instanceof Error ? error.message : String(error),
      tooLarge: error instanceof UploadTooLargeError,
    }) ?? item
    settledListeners.forEach((listener) => listener(failed, error))
    throw error
  }
  useUploadStore.getState().dismissUpload(id)
  const completed = saved.name === item.name ? item : { ...item, name: saved.name }
  settledListeners.forEach((listener) => listener(completed))
  return saved
}
