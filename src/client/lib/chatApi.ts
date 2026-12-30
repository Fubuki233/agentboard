/**
 * Client API helpers for ACP agents, chat CRUD, message submission, permission
 * replies, answers to Claude's questions, and SSE streaming. Uses `appPath` so gateway base paths work seamlessly.
 */
import type {
  AcpAgentSummary,
  AcpChatDetail,
  AcpChatSummary,
  AcpRemoteSession,
  ChatAttachment,
  AcpAuthStatus,
  ChatBackgroundTask,
  ChatCliStatus,
  ChatLoginMethod,
  ChatMessage,
  ChatRewindPoint,
  ChatRewindResult,
  ChatSessionUsage,
  ChatPart,
  ChatQuestionAnswers,
  ChatStreamEvent,
  QueuedChatMessage,
} from '@shared/acp'
import type { ChatProgressSnapshot } from '@shared/chatProgress'
import { appPath } from './basePath'

async function parseJsonResponse<T>(response: Response, fallbackError: string): Promise<T> {
  if (!response.ok) {
    let message = fallbackError
    try {
      const data = (await response.json()) as { error?: string; message?: string }
      message = data.error || data.message || fallbackError
    } catch {
      const text = await response.text().catch(() => '')
      if (text.trim()) message = text.trim()
    }
    throw new Error(message)
  }
  return (await response.json()) as T
}

function buildQuery(params: Record<string, string | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : v)
  }
  const str = sp.toString()
  return str ? `?${str}` : ''
}

export async function fetchAcpAgents(systemUser?: string): Promise<AcpAgentSummary[]> {
  const res = await fetch(appPath(`/api/acp/agents${buildQuery({ systemUser })}`))
  const data = await parseJsonResponse<{ agents: AcpAgentSummary[] }>(res, '无法获取 Agent 列表')
  return data.agents
}

export async function fetchChats(options: {
  systemUser?: string
  slot?: string
  includeArchived?: boolean
}): Promise<AcpChatSummary[]> {
  const res = await fetch(
    appPath(
      `/api/chats${buildQuery({
        systemUser: options.systemUser,
        slot: options.slot,
        archived: options.includeArchived ? '1' : undefined,
      })}`
    )
  )
  const data = await parseJsonResponse<{ chats: AcpChatSummary[] }>(res, '无法加载聊天列表')
  return data.chats
}

export async function fetchChatDetail(
  chatId: string,
  systemUser?: string,
  options?: { limit?: number; timeoutMs?: number }
): Promise<AcpChatDetail> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}${buildQuery({
        systemUser,
        limit: options?.limit ? String(options.limit) : undefined,
      })}`
    ),
    options?.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : undefined
  )
  const data = await parseJsonResponse<{ chat: AcpChatDetail }>(res, '无法加载聊天详情')
  return data.chat
}

export async function fetchOlderChatMessagesApi(
  chatId: string,
  options: { systemUser?: string; beforeId: string; limit?: number }
): Promise<{ messages: ChatMessage[]; hasMore: boolean; hasMoreNewer?: boolean; total: number }> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/messages${buildQuery({
        systemUser: options.systemUser,
        before: options.beforeId,
        limit: options.limit ? String(options.limit) : undefined,
      })}`
    )
  )
  return await parseJsonResponse<{
    messages: ChatMessage[]
    hasMore: boolean
    hasMoreNewer?: boolean
    total: number
  }>(res, '加载历史消息失败')
}

export async function fetchNewerChatMessagesApi(
  chatId: string,
  options: { systemUser?: string; afterId: string; limit?: number }
): Promise<{ messages: ChatMessage[]; hasMore: boolean; hasMoreNewer: boolean; total: number }> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/messages${buildQuery({
        systemUser: options.systemUser,
        after: options.afterId,
        limit: options.limit ? String(options.limit) : undefined,
      })}`
    )
  )
  return await parseJsonResponse<{
    messages: ChatMessage[]
    hasMore: boolean
    hasMoreNewer: boolean
    total: number
  }>(res, '加载新消息失败')
}

export async function createChatApi(input: {
  systemUser?: string
  slot?: string
  agentId: string
  cwd: string
  title?: string
  acpSessionId?: string
}): Promise<AcpChatSummary> {
  const res = await fetch(appPath('/api/chats'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const data = await parseJsonResponse<{ chat: AcpChatSummary }>(res, '创建聊天失败')
  return data.chat
}

export async function updateChatApi(
  chatId: string,
  patch: {
    systemUser?: string
    title?: string
    pinned?: boolean
    archived?: boolean
    modeId?: string
    configOption?: { id: string; value: string | boolean }
  }
): Promise<AcpChatSummary> {
  const res = await fetch(appPath(`/api/chats/${encodeURIComponent(chatId)}`), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  const data = await parseJsonResponse<{ chat: AcpChatSummary }>(res, '更新聊天失败')
  return data.chat
}

export async function deleteChatApi(chatId: string, systemUser?: string): Promise<void> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}${buildQuery({ systemUser })}`),
    { method: 'DELETE' }
  )
  await parseJsonResponse<{ ok: boolean }>(res, '删除聊天失败')
}

export async function forkChatApi(chatId: string, systemUser?: string): Promise<AcpChatSummary> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/fork${buildQuery({ systemUser })}`),
    { method: 'POST' }
  )
  const data = await parseJsonResponse<{ chat: AcpChatSummary }>(res, '创建分支会话失败')
  return data.chat
}

export async function resetChatContextApi(
  chatId: string,
  systemUser?: string
): Promise<{ chat: AcpChatSummary; systemMessage: ChatMessage }> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/reset${buildQuery({ systemUser })}`),
    { method: 'POST' }
  )
  return await parseJsonResponse<{ chat: AcpChatSummary; systemMessage: ChatMessage }>(
    res,
    '清空上下文失败'
  )
}

export async function fetchResumableSessionsApi(
  chatId: string,
  options: { systemUser?: string; allCwds?: boolean } = {}
): Promise<AcpRemoteSession[]> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/resumable${buildQuery({
        systemUser: options.systemUser,
        all: options.allCwds ? '1' : undefined,
      })}`
    )
  )
  const data = await parseJsonResponse<{ sessions: AcpRemoteSession[] }>(
    res,
    '获取可恢复会话列表失败'
  )
  return data.sessions
}

export async function resumeChatSessionApi(
  chatId: string,
  input: {
    systemUser?: string
    sessionId?: string
    targetChatId?: string
    title?: string
    cwd?: string
  }
): Promise<{ chat: AcpChatSummary; detail: AcpChatDetail; switched: boolean }> {
  const res = await fetch(appPath(`/api/chats/${encodeURIComponent(chatId)}/resume`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return await parseJsonResponse<{ chat: AcpChatSummary; detail: AcpChatDetail; switched: boolean }>(
    res,
    '恢复历史会话失败'
  )
}

export interface SendChatMessageResponse {
  userMessage?: ChatMessage
  previousMessage?: ChatMessage
  steered?: boolean
  queued?: boolean
  queuedMessage?: QueuedChatMessage
  queuedMessages?: QueuedChatMessage[]
  chat: AcpChatSummary
}

/** `crypto.randomUUID` is missing on plain-http LAN addresses. */
export function newClientMessageId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export async function sendChatMessageApi(
  chatId: string,
  input: {
    systemUser?: string
    text: string
    attachments?: ChatAttachment[]
    mode?: 'steer' | 'queue' | 'interrupt'
    clientMessageId?: string
  },
  options?: { timeoutMs?: number }
): Promise<SendChatMessageResponse> {
  const res = await fetch(appPath(`/api/chats/${encodeURIComponent(chatId)}/messages`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // The browser may resend this request by itself; the id lets the server keep one.
    body: JSON.stringify({ clientMessageId: newClientMessageId(), ...input }),
    signal: options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
  })
  return await parseJsonResponse<SendChatMessageResponse>(res, '发送消息失败')
}

export async function removeQueuedMessageApi(
  chatId: string,
  queuedId: string,
  systemUser?: string
): Promise<{ queuedMessages: QueuedChatMessage[] }> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/queue/${encodeURIComponent(queuedId)}${buildQuery({ systemUser })}`
    ),
    { method: 'DELETE' }
  )
  return await parseJsonResponse<{ queuedMessages: QueuedChatMessage[] }>(
    res,
    '移除排队消息失败'
  )
}

export async function promoteQueuedMessageApi(
  chatId: string,
  queuedId: string,
  systemUser?: string
): Promise<{
  started: boolean
  steered?: boolean
  previousMessage?: ChatMessage
  userMessage?: ChatMessage
  queuedMessages: QueuedChatMessage[]
  chat: AcpChatSummary
}> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/queue/${encodeURIComponent(queuedId)}/interrupt${buildQuery({ systemUser })}`
    ),
    { method: 'POST' }
  )
  return await parseJsonResponse<{
    started: boolean
    steered?: boolean
    previousMessage?: ChatMessage
    userMessage?: ChatMessage
    queuedMessages: QueuedChatMessage[]
    chat: AcpChatSummary
  }>(res, '插入发送失败')
}

export async function answerChatPermissionApi(
  chatId: string,
  input: { systemUser?: string; requestId: string; optionId: string | null }
): Promise<void> {
  const res = await fetch(appPath(`/api/chats/${encodeURIComponent(chatId)}/permission`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  await parseJsonResponse<{ ok: boolean }>(res, '提交权限决策失败')
}

/** `answers: null` skips the question. */
export async function answerChatQuestionApi(
  chatId: string,
  input: { systemUser?: string; requestId: string; answers: ChatQuestionAnswers | null }
): Promise<void> {
  const res = await fetch(appPath(`/api/chats/${encodeURIComponent(chatId)}/question`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  await parseJsonResponse<{ ok: boolean }>(res, '提交回答失败')
}

export async function stopChatTurnApi(chatId: string, systemUser?: string): Promise<void> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/stop${buildQuery({ systemUser })}`),
    { method: 'POST' }
  )
  await parseJsonResponse<{ ok: boolean }>(res, '停止回复失败')
}

export async function fetchChatTasksApi(
  chatId: string,
  systemUser?: string
): Promise<ChatBackgroundTask[]> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/tasks${buildQuery({ systemUser })}`)
  )
  const data = await parseJsonResponse<{ tasks: ChatBackgroundTask[] }>(res, '无法加载后台任务')
  return data.tasks
}

/** Progress of the chat's long-running scripts, or of every session's with scope `all`. */
export async function fetchChatProgressApi(
  chatId: string,
  systemUser: string,
  scope: 'session' | 'all'
): Promise<ChatProgressSnapshot> {
  const query = buildQuery({ systemUser, scope: scope === 'all' ? 'all' : undefined })
  const res = await fetch(appPath(`/api/chats/${encodeURIComponent(chatId)}/progress${query}`))
  const data = await parseJsonResponse<Partial<ChatProgressSnapshot>>(res, '无法读取任务进度')
  // An unexpected answer must not reach the renderer: it would take the whole chat down.
  if (!Array.isArray(data.jobs) || typeof data.now !== 'number') throw new Error('无法读取任务进度')
  return { jobs: data.jobs, now: data.now }
}

export interface BackgroundTaskOutputResponse {
  task: ChatBackgroundTask
  output: string
  truncated: boolean
  source: 'file' | 'stream' | 'summary'
  messages?: ChatMessage[]
  activeParts?: ChatPart[]
}

export async function fetchChatTaskOutputApi(
  chatId: string,
  taskId: string,
  systemUser?: string
): Promise<BackgroundTaskOutputResponse> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/tasks/${encodeURIComponent(taskId)}/output${buildQuery({ systemUser })}`
    )
  )
  return await parseJsonResponse<BackgroundTaskOutputResponse>(res, '无法读取任务输出')
}

export async function stopChatTaskApi(
  chatId: string,
  taskId: string,
  systemUser?: string
): Promise<{ stopped: boolean; tasks: ChatBackgroundTask[] }> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/tasks/${encodeURIComponent(taskId)}/stop${buildQuery({ systemUser })}`
    ),
    { method: 'POST' }
  )
  return await parseJsonResponse<{ stopped: boolean; tasks: ChatBackgroundTask[] }>(
    res,
    '停止后台任务失败'
  )
}

/**
 * Opens an EventSource SSE stream for an active chat turn.
 * Returns a cleanup callback that closes the stream.
 */
export function subscribeChatStream(
  chatId: string,
  systemUser: string | undefined,
  onEvent: (event: ChatStreamEvent) => void,
  onError?: () => void
): () => void {
  const url = appPath(`/api/chats/${encodeURIComponent(chatId)}/stream${buildQuery({ systemUser })}`)
  const source = new EventSource(url)

  source.onmessage = (event) => {
    try {
      const parsed = JSON.parse(event.data) as ChatStreamEvent
      onEvent(parsed)
      if (parsed.type === 'end') {
        source.close()
      }
    } catch {
      // Ignore malformed SSE payload.
    }
  }

  source.onerror = () => {
    source.close()
    onError?.()
  }

  return () => {
    source.close()
  }
}

function chatCliPath(chatId: string, action: string, systemUser?: string): string {
  return appPath(`/api/chats/${encodeURIComponent(chatId)}/cli/${action}${buildQuery({ systemUser })}`)
}

/** /status: the agent's `auth/status`, `quota/status` and `session/status` answers. */
export async function fetchChatCliStatusApi(chatId: string, systemUser?: string): Promise<ChatCliStatus> {
  const res = await fetch(chatCliPath(chatId, 'status', systemUser))
  return parseJsonResponse<ChatCliStatus>(res, '无法读取 Agent 状态')
}

/** /cost: the session usage the agent reported, or null before the first report. */
export async function fetchChatCliUsageApi(
  chatId: string,
  systemUser?: string
): Promise<ChatSessionUsage | null> {
  const res = await fetch(chatCliPath(chatId, 'usage', systemUser))
  const data = await parseJsonResponse<{ usage: ChatSessionUsage | null }>(res, '无法读取用量')
  return data.usage
}

/** /login: the terminal login methods the agent offers. */
export async function fetchChatLoginMethodsApi(
  chatId: string,
  systemUser?: string
): Promise<ChatLoginMethod[]> {
  const res = await fetch(chatCliPath(chatId, 'login-methods', systemUser))
  const data = await parseJsonResponse<{ methods: ChatLoginMethod[] }>(res, '无法读取登录方式')
  return data.methods
}

/** /logout: signs the agent's CLI out on the host; returns the new auth status. */
export async function logoutChatAgentApi(
  chatId: string,
  systemUser?: string
): Promise<AcpAuthStatus | null> {
  const res = await fetch(chatCliPath(chatId, 'logout', systemUser), { method: 'POST' })
  const data = await parseJsonResponse<{ auth: AcpAuthStatus | null }>(res, '退出登录失败')
  return data.auth
}

/** /rewind picker: earlier user messages the agent can rewind to. */
export async function fetchChatRewindPointsApi(
  chatId: string,
  systemUser?: string
): Promise<ChatRewindPoint[]> {
  const res = await fetch(chatCliPath(chatId, 'rewind-points', systemUser))
  const data = await parseJsonResponse<{ points: ChatRewindPoint[] }>(res, '无法读取可回退的消息')
  return data.points
}

export async function rewindChatApi(
  chatId: string,
  input: { systemUser?: string; cursorId: string }
): Promise<ChatRewindResult> {
  const res = await fetch(chatCliPath(chatId, 'rewind'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return parseJsonResponse<ChatRewindResult>(res, '回退失败')
}
