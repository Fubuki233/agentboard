// Thin client for the session-scoped /api/files routes used by the file manager.
import type { ManagedFileListing } from '@shared/types'
import { appPath } from './basePath'

export interface FileApiContext {
  sessionId: string
  systemUser: string
}

function query(ctx: FileApiContext, path?: string): string {
  const params = new URLSearchParams({ sessionId: ctx.sessionId, systemUser: ctx.systemUser })
  if (path !== undefined) params.set('path', path)
  return params.toString()
}

async function ensureOk(response: Response, fallback: string): Promise<Response> {
  if (response.ok) return response
  let message = fallback
  try {
    const payload = await response.json() as { message?: string; error?: string }
    message = payload.message || payload.error || fallback
  } catch {
    // Non-JSON error bodies fall back to the generic message.
  }
  throw new Error(message)
}

function sendJson(method: string, body: Record<string, string>): RequestInit {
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

export async function uploadFile(ctx: FileApiContext, parent: string, file: File): Promise<void> {
  const form = new FormData()
  form.set('sessionId', ctx.sessionId)
  form.set('systemUser', ctx.systemUser)
  form.set('path', parent)
  form.set('file', file)
  await ensureOk(
    await fetch(appPath('/api/files/upload'), { method: 'POST', body: form }),
    'Failed to upload'
  )
}

export function downloadUrl(ctx: FileApiContext, path: string): string {
  return appPath(`/api/files/download?${query(ctx, path)}`)
}
