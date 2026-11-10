// Thin client for the session-scoped /api/files routes used by the file manager.
import type { ManagedFileListing } from '@shared/types'
import { appPath } from './basePath'

export interface FileApiContext {
  sessionId: string
  systemUser: string
}

// Raised when a proxy in front of the server rejects the upload with 413
// (its body is not JSON, so the generic message would hide the cause).
export class UploadTooLargeError extends Error {
  constructor() {
    super('File is too large')
    this.name = 'UploadTooLargeError'
  }
}

function query(ctx: FileApiContext, path?: string): string {
  const params = new URLSearchParams({ sessionId: ctx.sessionId, systemUser: ctx.systemUser })
  if (path !== undefined) params.set('path', path)
  return params.toString()
}

function errorMessage(body: string, fallback: string): string {
  try {
    const payload = JSON.parse(body) as { message?: string; error?: string }
    return payload.message || payload.error || fallback
  } catch {
    // Non-JSON error bodies fall back to the generic message.
    return fallback
  }
}

async function ensureOk(response: Response, fallback: string): Promise<Response> {
  if (response.ok) return response
  throw new Error(errorMessage(await response.text().catch(() => ''), fallback))
}

function sendJson(method: string, body: Record<string, unknown>): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export async function listDirectory(ctx: FileApiContext, path: string): Promise<ManagedFileListing> {
  const response = await ensureOk(await fetch(appPath(`/api/files?${query(ctx, path)}`)), 'Failed to load files')
  return await response.json() as ManagedFileListing
}

export async function createFolder(ctx: FileApiContext, parent: string, name: string): Promise<void> {
  await ensureOk(
    await fetch(appPath('/api/files/folders'), sendJson('POST', { ...ctx, path: parent, name })),
    'Failed to create folder'
  )
}

export async function renameEntry(ctx: FileApiContext, path: string, name: string): Promise<void> {
  await ensureOk(
    await fetch(appPath('/api/files'), sendJson('PATCH', { ...ctx, path, name })),
    'Failed to rename'
  )
}

export async function deleteEntry(ctx: FileApiContext, path: string): Promise<void> {
  await ensureOk(
    await fetch(appPath(`/api/files?${query(ctx, path)}`), { method: 'DELETE' }),
    'Failed to delete'
  )
}

async function transfer(
  action: 'copy' | 'move',
  ctx: FileApiContext,
  paths: string[],
  target: string
): Promise<string[]> {
  const response = await ensureOk(
    await fetch(appPath(`/api/files/${action}`), sendJson('POST', { ...ctx, paths, target })),
    action === 'copy' ? 'Failed to copy' : 'Failed to move'
  )
  return (await response.json() as { paths: string[] }).paths
}

export function copyEntries(ctx: FileApiContext, paths: string[], target: string): Promise<string[]> {
  return transfer('copy', ctx, paths, target)
}

export function moveEntries(ctx: FileApiContext, paths: string[], target: string): Promise<string[]> {
  return transfer('move', ctx, paths, target)
}

// XMLHttpRequest instead of fetch: fetch exposes no upload progress events.
// The file is the raw body so the server can stream it to disk at any size.
export function uploadFile(
  ctx: FileApiContext,
  parent: string,
  file: File,
  onProgress?: (loaded: number, total: number) => void
): Promise<void> {
  const params = new URLSearchParams(query(ctx, parent))
  params.set('name', file.name)
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', appPath(`/api/files/upload?${params}`))
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded, event.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else if (xhr.status === 413) reject(new UploadTooLargeError())
      else reject(new Error(errorMessage(xhr.responseText, 'Failed to upload')))
    }
    xhr.onerror = () => reject(new Error('Failed to upload'))
    xhr.send(file)
  })
}

export function downloadUrl(ctx: FileApiContext, path: string): string {
  return appPath(`/api/files/download?${query(ctx, path)}`)
}
