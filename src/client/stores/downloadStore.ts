/**
 * downloadStore.ts - Staged downloads in flight, owned by the page so closing
 * the file manager or preview modal keeps progress and fallback download links visible.
 */
import { create } from 'zustand'
import {
  awaitStagedDownload,
  downloadUrl,
  requestDownloadTicket,
  triggerBrowserDownload,
  type DownloadPollOptions,
  type FileApiContext,
} from '../lib/fileManagerApi'

export const DEFAULT_READY_TTL_MS = 60_000

export type DownloadItemState = 'preparing' | 'ready' | 'failed'

export interface DownloadItem {
  id: number
  name: string
  loaded: number
  total: number
  state: DownloadItemState
  url?: string
  error?: string
}

interface DownloadStoreState {
  downloads: DownloadItem[]
  dismissDownload: (id: number) => void
}

let nextId = 0
const readyTimers = new Map<number, ReturnType<typeof setTimeout>>()

function clearReadyTimer(id: number): void {
  const timer = readyTimers.get(id)
  if (!timer) return
  clearTimeout(timer)
  readyTimers.delete(id)
}

export const useDownloadStore = create<DownloadStoreState>()((set) => ({
  downloads: [],
  dismissDownload: (id) => {
    clearReadyTimer(id)
    set((state) => ({ downloads: state.downloads.filter((item) => item.id !== id) }))
  },
}))

function patch(id: number, change: Partial<DownloadItem>): void {
  useDownloadStore.setState((state) => ({
    downloads: state.downloads.map((item) => (item.id === id ? { ...item, ...change } : item)),
  }))
}

function fallbackFileName(path: string, fallbackName?: string): string {
  if (fallbackName && fallbackName.trim()) return fallbackName
  return path.split('/').filter(Boolean).pop() || 'download'
}

export interface StartDownloadOptions {
  trigger?: (url: string, name?: string) => void
  readyTtlMs?: number
  pollMs?: DownloadPollOptions
}

export async function startDownload(
  ctx: FileApiContext,
  path: string,
  fallbackName?: string,
  options?: StartDownloadOptions
): Promise<void> {
  const trigger = options?.trigger ?? triggerBrowserDownload
  const readyTtlMs = options?.readyTtlMs ?? DEFAULT_READY_TTL_MS
  const displayName = fallbackFileName(path, fallbackName)

  let ticket
  try {
    ticket = await requestDownloadTicket(ctx, path)
  } catch (error) {
    const id = ++nextId
    useDownloadStore.setState((state) => ({
      downloads: [
        ...state.downloads,
        {
          id,
          name: displayName,
          loaded: 0,
          total: 0,
          state: 'failed',
          error: error instanceof Error ? error.message : String(error),
        },
      ],
    }))
    throw error
  }

  if (ticket.mode === 'direct') {
    trigger(downloadUrl(ctx, path), fallbackName || displayName)
    return
  }

  const id = ++nextId
  const stagedName = ticket.name || displayName
  useDownloadStore.setState((state) => ({
    downloads: [
      ...state.downloads,
      {
        id,
        name: stagedName,
        loaded: 0,
        total: ticket.size,
        state: 'preparing',
      },
    ],
  }))

  let ready
  try {
    ready = await awaitStagedDownload(
      ticket.ticket,
      (loaded, total) => { patch(id, { loaded, total }) },
      options?.pollMs
    )
  } catch (error) {
    patch(id, {
      state: 'failed',
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }

  const finalName = ready.name || stagedName
  patch(id, {
    state: 'ready',
    name: finalName,
    loaded: ticket.size,
    total: ticket.size,
    url: ready.url,
  })
  trigger(ready.url, finalName)

  if (readyTtlMs > 0 && useDownloadStore.getState().downloads.some((item) => item.id === id)) {
    const timer = setTimeout(() => {
      readyTimers.delete(id)
      useDownloadStore.getState().dismissDownload(id)
    }, readyTtlMs)
    readyTimers.set(id, timer)
  }
}
