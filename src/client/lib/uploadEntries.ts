/**
 * uploadEntries.ts - Captures desktop file/folder drops and folder-picker selections
 * into a tree, creates subdirectories top-down, and uploads files with bounded concurrency.
 */
import type { DragEvent } from 'react'
import { createFolder, type FileApiContext, type UploadConflictPolicy } from './fileManagerApi'
import { notifyFolderChanged, reportUploadFailure, startUpload } from '../stores/uploadStore'

export const USER_UPLOADS_DIR = 'user_uploads'
const DEFAULT_UPLOAD_CONCURRENCY = 4

export function hasOsFiles(event: Pick<DragEvent, 'dataTransfer'>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

/**
 * The drop effect for desktop files: copy when the source allows it, otherwise
 * whichever effect it does allow. An effect the source does not offer makes the
 * browser refuse the drop, and some file managers offer only move or link.
 */
export function osFileDropEffect(
  effectAllowed: DataTransfer['effectAllowed'] | undefined
): DataTransfer['dropEffect'] {
  const allowed = (effectAllowed ?? 'all').toLowerCase()
  if (allowed === 'all' || allowed === 'uninitialized' || allowed === 'none' || allowed.includes('copy')) return 'copy'
  return allowed.includes('move') ? 'move' : 'link'
}

export interface DropEntry {
  readonly isFile: boolean
  readonly isDirectory: boolean
  readonly name: string
}

export interface DropFileEntry extends DropEntry {
  readonly isFile: true
  file: (success: (file: File) => void, error?: (err: unknown) => void) => void
}

export interface DropDirectoryReader {
  readEntries: (success: (entries: DropEntry[]) => void, error?: (err: unknown) => void) => void
}

export interface DropDirectoryEntry extends DropEntry {
  readonly isDirectory: true
  createReader: () => DropDirectoryReader
}

export type UploadTreeNode =
  | { kind: 'file'; name: string; file: File }
  | { kind: 'directory'; name: string; children: UploadTreeNode[] }

export interface CapturedDrop {
  entries: DropEntry[]
  files: File[]
}

interface DataTransferLike {
  items?: ArrayLike<{
    kind?: string
    webkitGetAsEntry?: () => DropEntry | null
  }> | null
  files?: ArrayLike<File> | null
}

/**
 * Reads DataTransfer items synchronously during the `drop` event before the browser
 * clears the drag payload. Directory traversal happens asynchronously afterwards.
 */
export function captureDataTransfer(dataTransfer: DataTransferLike | null | undefined): CapturedDrop {
  if (!dataTransfer) return { entries: [], files: [] }
  const entries: DropEntry[] = []
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : []
  for (const item of items) {
    if (item.kind !== 'file') continue
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
    if (entry) entries.push(entry)
  }
  const files = dataTransfer.files ? Array.from(dataTransfer.files) : []
  return { entries, files }
}

function readAllDirectoryEntries(directory: DropDirectoryEntry): Promise<DropEntry[]> {
  const reader = directory.createReader()
  const collected: DropEntry[] = []
  return new Promise((resolve, reject) => {
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(collected)
          return
        }
        collected.push(...batch)
        readBatch()
      }, reject)
    }
    readBatch()
  })
}

function readFileFromEntry(entry: DropFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject)
  })
}

async function readEntryNode(entry: DropEntry): Promise<UploadTreeNode | null> {
  if (!entry.name || entry.name === '.' || entry.name === '..') return null
  if (entry.isFile) {
    const file = await readFileFromEntry(entry as DropFileEntry)
    return { kind: 'file', name: entry.name, file }
  }
  if (entry.isDirectory) {
    const rawChildren = await readAllDirectoryEntries(entry as DropDirectoryEntry)
    const children: UploadTreeNode[] = []
    for (const child of rawChildren) {
      const node = await readEntryNode(child)
      if (node) children.push(node)
    }
    return { kind: 'directory', name: entry.name, children }
  }
  return null
}

/** Builds a nested upload tree from Files (including `<input webkitdirectory>` selections). */
export function uploadNodesFromFiles(files: readonly File[]): UploadTreeNode[] {
  const roots: UploadTreeNode[] = []

  const getOrCreateDir = (list: UploadTreeNode[], name: string): Extract<UploadTreeNode, { kind: 'directory' }> => {
    const existing = list.find(
      (node): node is Extract<UploadTreeNode, { kind: 'directory' }> => node.kind === 'directory' && node.name === name
    )
    if (existing) return existing
    const created: Extract<UploadTreeNode, { kind: 'directory' }> = { kind: 'directory', name, children: [] }
    list.push(created)
    return created
  }

  for (const file of files) {
    const rawRelative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || ''
    const segments = rawRelative
      .replace(/\\/g, '/')
      .split('/')
      .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    if (segments.length <= 1) {
      if (file.name) roots.push({ kind: 'file', name: file.name, file })
      continue
    }
    let current = roots
    for (let index = 0; index < segments.length - 1; index++) {
      current = getOrCreateDir(current, segments[index]!).children
    }
    const leafName = segments[segments.length - 1] || file.name
    if (leafName) current.push({ kind: 'file', name: leafName, file })
  }

  return roots
}

/** Resolves a captured drop into a normalized tree of files and directories. */
export async function resolveCapturedDrop(captured: CapturedDrop): Promise<UploadTreeNode[]> {
  if (captured.entries.length > 0) {
    const nodes: UploadTreeNode[] = []
    for (const entry of captured.entries) {
      const node = await readEntryNode(entry).catch(() => null)
      if (node) nodes.push(node)
    }
    return nodes
  }
  return uploadNodesFromFiles(captured.files)
}

interface PlannedFileUpload {
  parent: string
  file: File
  displayName?: string
  onConflict: UploadConflictPolicy
  onUploaded?: (savedPath: string) => void
  onSettled?: (ok: boolean) => void
}

async function runPool(tasks: readonly (() => Promise<void>)[], concurrency: number): Promise<void> {
  if (tasks.length === 0) return
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (nextIndex < tasks.length) {
      const index = nextIndex++
      await tasks[index]!()
    }
  })
  await Promise.all(workers)
}

export interface UploadTreeOptions {
  /**
   * `merge`: reuses existing folders and refuses to overwrite existing files (Explorer / File Manager).
   * `rename`: gives colliding top-level files/folders a unique suffix (e.g. `name-2.png`) so drops always land.
   */
  mode?: 'merge' | 'rename'
  concurrency?: number
}

/**
 * Creates folders top-down and uploads all files in `nodes` into `targetDir`.
 * Returns the saved server paths of the top-level items that succeeded, in order.
 */
export async function uploadTreeNodes(
  ctx: FileApiContext,
  targetDir: string,
  nodes: readonly UploadTreeNode[],
  options?: UploadTreeOptions
): Promise<string[]> {
  const mode = options?.mode ?? 'merge'
  const concurrency = Math.max(1, options?.concurrency ?? DEFAULT_UPLOAD_CONCURRENCY)
  const plannedFiles: PlannedFileUpload[] = []
  const topLevelResults: Array<{ path: string | null; fileCount: number; okCount: number }> = []

  const prepareChildren = async (
    parentDir: string,
    children: readonly UploadTreeNode[],
    prefix: string,
    topTracker: { fileCount: number; okCount: number }
  ): Promise<void> => {
    for (const child of children) {
      const relative = prefix ? `${prefix}/${child.name}` : child.name
      if (child.kind === 'file') {
        topTracker.fileCount++
        plannedFiles.push({
          parent: parentDir,
          file: child.file,
          displayName: relative,
          onConflict: 'fail',
          onSettled: (ok) => {
            if (ok) topTracker.okCount++
          },
        })
      } else {
        try {
          const created = await createFolder(ctx, parentDir, child.name, { onConflict: 'existOk' })
          notifyFolderChanged(ctx.sessionId, parentDir)
          await prepareChildren(created.path, child.children, relative, topTracker)
        } catch (error) {
          reportUploadFailure(ctx.sessionId, parentDir, relative, error)
        }
      }
    }
  }

  for (const node of nodes) {
    if (node.kind === 'file') {
      const slot = { path: null as string | null, fileCount: 1, okCount: 0 }
      topLevelResults.push(slot)
      plannedFiles.push({
        parent: targetDir,
        file: node.file,
        onConflict: mode === 'rename' ? 'rename' : 'fail',
        onUploaded: (savedPath) => {
          slot.path = savedPath
          slot.okCount = 1
        },
      })
    } else {
      const slot = { path: null as string | null, fileCount: 0, okCount: 0 }
      topLevelResults.push(slot)
      try {
        const created = await createFolder(ctx, targetDir, node.name, {
          onConflict: mode === 'rename' ? 'rename' : 'existOk',
        })
        notifyFolderChanged(ctx.sessionId, targetDir)
        slot.path = created.path
        await prepareChildren(created.path, node.children, created.name, slot)
      } catch (error) {
        reportUploadFailure(ctx.sessionId, targetDir, node.name, error)
      }
    }
  }

  await runPool(
    plannedFiles.map((job) => async () => {
      try {
        const saved = await startUpload(ctx, job.parent, job.file, {
          onConflict: job.onConflict,
          displayName: job.displayName,
        })
        job.onUploaded?.(saved.path)
        job.onSettled?.(true)
      } catch {
        job.onSettled?.(false)
      }
    }),
    concurrency
  )

  return topLevelResults
    .filter((entry): entry is { path: string; fileCount: number; okCount: number } =>
      entry.path !== null && (entry.fileCount === 0 || entry.okCount > 0)
    )
    .map((entry) => entry.path)
}

/**
 * Ensures `<projectPath>/user_uploads` exists, uploads dropped files/folders into it
 * (auto-renaming colliding top-level items), and returns the uploaded top-level paths.
 */
export async function uploadToUserUploads(
  ctx: FileApiContext,
  projectPath: string,
  nodes: readonly UploadTreeNode[],
  options?: { concurrency?: number }
): Promise<string[]> {
  if (nodes.length === 0) return []
  let uploadsDir: string
  try {
    const ensured = await createFolder(ctx, projectPath, USER_UPLOADS_DIR, { onConflict: 'existOk' })
    uploadsDir = ensured.path
    notifyFolderChanged(ctx.sessionId, projectPath)
  } catch (error) {
    reportUploadFailure(ctx.sessionId, projectPath, USER_UPLOADS_DIR, error)
    return []
  }
  return uploadTreeNodes(ctx, uploadsDir, nodes, { mode: 'rename', concurrency: options?.concurrency })
}
