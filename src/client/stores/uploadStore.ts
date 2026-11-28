/**
 * uploadStore.ts - File uploads in flight, owned by the page rather than the file manager,
 * so closing the manager neither stops an upload nor hides its progress or failure.
 */
import { create } from 'zustand'
import { uploadFile, UploadTooLargeError, type FileApiContext, type UploadPhase } from '../lib/fileManagerApi'

export interface UploadItem {
  id: number
  name: string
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

interface UploadState {
  uploads: UploadItem[]
  // Open file managers show the rows themselves; the floating tray covers the rest.
  managerViews: number
  dismissUpload: (id: number) => void
  addManagerView: () => () => void
}

let nextId = 0
const settledListeners = new Set<SettledListener>()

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

// Resolves when the file is in place; rejects with the upload's error, which also
// stays on the item so it is visible after the view that started it has closed.
export async function startUpload(ctx: FileApiContext, parent: string, file: File): Promise<void> {
  const id = ++nextId
  const item: UploadItem = {
    id, name: file.name, sessionId: ctx.sessionId, parent, loaded: 0, total: file.size, phase: 'sending',
  }
  useUploadStore.setState((state) => ({ uploads: [...state.uploads, item] }))
  try {
    await uploadFile(ctx, parent, file, (loaded, total, phase) => { patch(id, { loaded, total, phase }) })
  } catch (error) {
    const failed = patch(id, {
      error: error instanceof Error ? error.message : String(error),
      tooLarge: error instanceof UploadTooLargeError,
    }) ?? item
    settledListeners.forEach((listener) => listener(failed, error))
    throw error
  }
  useUploadStore.getState().dismissUpload(id)
  settledListeners.forEach((listener) => listener(item))
}
