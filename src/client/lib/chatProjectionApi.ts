/**
 * chatProjectionApi.ts - Typed HTTP fetchers for server-side incremental
 * session projections and full uncompacted turn diffs.
 */
import type { ChatSessionProjection, ChatTurnDiffPayload } from '@shared/acp'
import { appPath } from './basePath'

function buildQuery(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, v)
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const msg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `HTTP ${res.status}`
    throw new Error(msg)
  }
  return parsed as T
}

export async function fetchChatProjection(
  chatId: string,
  systemUser?: string
): Promise<ChatSessionProjection> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/projection${buildQuery({ systemUser })}`)
  )
  const data = await parseJson<{ projection: ChatSessionProjection }>(res)
  return data.projection
}

export async function fetchTurnDiffs(
  chatId: string,
  messageId: string,
  systemUser?: string
): Promise<ChatTurnDiffPayload> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(messageId)}/diffs${buildQuery({ systemUser })}`
    )
  )
  const data = await parseJson<{ diff: ChatTurnDiffPayload }>(res)
  return data.diff
}
