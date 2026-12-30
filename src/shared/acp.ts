/**
 * Shared types for Agent Client Protocol (ACP) chat sessions, streaming turns,
 * and configuration options used across server and client.
 */

export type AcpAgentId = 'agy' | 'claude' | 'codex' | 'dsh' | (string & {})

export interface AcpOptionChoice {
  value: string
  name: string
  description?: string
}

export interface AcpOptionGroup {
  group: string
  name: string
  options: AcpOptionChoice[]
}

export interface AcpBooleanConfigOption {
  id: string
  name: string
  description?: string
  category?: string
  type: 'boolean'
  currentValue: boolean
}

export interface AcpSelectConfigOption {
  id: string
  name: string
  description?: string
  category?: string
  type: 'select'
  currentValue: string
  options: Array<AcpOptionChoice | AcpOptionGroup>
}

export type AcpConfigOption = AcpBooleanConfigOption | AcpSelectConfigOption

export interface AcpModeInfo {
  id: string
  name: string
  description?: string
}

export interface AcpModesState {
  current: string
  /** If modes are backed by a configOption of category "mode", holds its configId. */
  optionId?: string
  available: AcpModeInfo[]
}

export interface AcpSlashCommand {
  name: string
  description?: string
  hint?: string
}

export interface AcpAgentSummary {
  id: string
  name: string
  available: boolean
  running: boolean
  busy: boolean
  command: string[]
  error?: string
  configOptions?: AcpConfigOption[]
  modes?: AcpModesState | null
}

export interface ChatDiffBlock {
  path: string
  oldText?: string
  newText: string
}

export interface ChatToolLocation {
  path: string
  line?: number
}

export interface ChatPermissionOption {
  optionId: string
  name: string
  kind?: string
}

export interface ChatQuestionOption {
  value: string
  label: string
  description?: string
}

/** One question of Claude's AskUserQuestion; `customKey` is set when the user may type their own answer. */
export interface ChatQuestion {
  key: string
  text: string
  multiple: boolean
  options: ChatQuestionOption[]
  customKey?: string
}

export interface ChatQuestionAnswer {
  selected: string[]
  custom?: string
}

/** Answers by question key. */
export type ChatQuestionAnswers = Record<string, ChatQuestionAnswer>

export type ChatPart =
  | { type: 'text'; id: string; text: string }
  | { type: 'thought'; id: string; text: string; seconds?: number }
  | {
      type: 'plan'
      id: string
      entries: Array<{ content: string; status: string; priority?: string }>
    }
  | {
      type: 'tool'
      id: string
      title: string
      kind?: string
      status: 'pending' | 'in_progress' | 'completed' | 'failed'
      input?: string
      output?: string
      diffs?: ChatDiffBlock[]
      locations?: ChatToolLocation[]
      seconds?: number
    }
  | {
      type: 'permission'
      id: string
      requestId: string
      title: string
      description?: string
      options: ChatPermissionOption[]
      status: 'pending' | 'answered' | 'expired'
      chosenOptionId?: string
      chosenLabel?: string
    }
  | {
      type: 'question'
      id: string
      requestId: string
      toolCallId?: string
      questions: ChatQuestion[]
      status: 'pending' | 'answered' | 'skipped' | 'expired'
      answers?: ChatQuestionAnswers
    }
  | { type: 'outputs'; id: string; paths: string[] }
  | { type: 'error'; id: string; message: string }

export interface ChatAttachment {
  id: string
  name: string
  path: string
  mime?: string
  size?: number
}

export interface QueuedChatMessage {
  id: string
  text: string
  attachments?: ChatAttachment[]
  createdAt: string
}

export type ChatBackgroundTaskKind = 'shell' | 'monitor' | 'subagent' | 'autonomous'

export type ChatBackgroundTaskStatus =
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'cancelled'

export interface ChatBackgroundTask {
  id: string
  kind: ChatBackgroundTaskKind
  name: string
  description?: string
  status: ChatBackgroundTaskStatus
  canStop?: boolean
  outputFilePath?: string
  toolCallId?: string
  summary?: string
  lastToolName?: string
  previewText?: string
  startedAt: string
  updatedAt: string
  usage?: {
    totalTokens: number
    toolUses: number
    durationMs: number
  }
}

export interface AcpRemoteSession {
  sessionId: string
  cwd: string
  title: string
  updatedAt?: string
  existingChatId?: string
  archived?: boolean
}

export interface ChatMessageMeta {
  seconds?: number
  stopReason?: string
  model?: string
  mode?: string
  cancelled?: boolean
}

export interface ChatMessage {
  id: string
  chatId: string
  role: 'user' | 'assistant' | 'system'
  content: string
  parts: ChatPart[]
  attachments?: ChatAttachment[]
  meta?: ChatMessageMeta
  createdAt: string
}

export type ChatLiveStatus = 'idle' | 'running' | 'waiting'

export interface AcpChatSummary {
  id: string
  systemUser: string
  slot: string | null
  agentId: string
  acpSessionId: string | null
  cwd: string
  title: string
  pinned: boolean
  archived: boolean
  modeId: string | null
  configOptions: AcpConfigOption[]
  modes: AcpModesState | null
  commands: AcpSlashCommand[]
  liveStatus: ChatLiveStatus
  activeBackgroundTaskCount?: number
  lastMessagePreview: string | null
  createdAt: string
  updatedAt: string
}

export interface AcpChatDetail extends AcpChatSummary {
  messages: ChatMessage[]
  hasMoreMessages?: boolean
  hasMoreNewerMessages?: boolean
  totalMessages?: number
  activeTurn: {
    startedAt: number
    parts: ChatPart[]
    waitingPermission: boolean
  } | null
  queuedMessages?: QueuedChatMessage[]
  backgroundTasks?: ChatBackgroundTask[]
}

export type ChatLoadOrder = 'reverse' | 'forward'

export type ChatStreamLoadFrame =
  | {
      type: 'meta'
      chat: Omit<AcpChatDetail, 'messages'>
      order: ChatLoadOrder
      anchorMessageId?: string | null
    }
  | {
      type: 'chunk'
      direction: ChatLoadOrder
      messages: ChatMessage[]
      hasMoreMessages: boolean
      hasMoreNewerMessages: boolean
      totalMessages: number
    }
  | {
      type: 'done'
      totalMessages: number
      hasMoreMessages: boolean
      hasMoreNewerMessages: boolean
    }

export type ChatStreamEvent =
  | { type: 'turn_start'; chatId: string; startedAt: number }
  | { type: 'part'; part: ChatPart }
  | { type: 'text_delta'; partId: string; delta: string }
  | { type: 'thought_delta'; partId: string; delta: string }
  | { type: 'permission'; part: Extract<ChatPart, { type: 'permission' }> }
  | { type: 'question'; part: Extract<ChatPart, { type: 'question' }> }
  | { type: 'modes'; modes: AcpModesState }
  | { type: 'config'; config: AcpConfigOption[]; modes?: AcpModesState | null }
  | { type: 'commands'; commands: AcpSlashCommand[] }
  | { type: 'title'; title: string }
  | { type: 'notice'; text: string }
  | { type: 'queue_update'; queued: QueuedChatMessage[] }
  | { type: 'tasks'; tasks: ChatBackgroundTask[] }
  | { type: 'error'; message: string }
  | {
      type: 'end'
      message?: ChatMessage
      cancelled?: boolean
      reconcile?: boolean
      nextUserMessage?: ChatMessage
      queuedMessages?: QueuedChatMessage[]
    }

/** `auth/status` answer of an ACP agent (ACP auth RFD), as the adapter sends it. */
export interface AcpAuthAccount {
  label: string
  description?: string
  email?: string
  organization?: string
  active?: boolean
  plan?: string
}

export interface AcpAuthStatus {
  state: 'authenticated' | 'unauthenticated' | 'unknown' | (string & {})
  accounts: AcpAuthAccount[]
}

/** One meter of a `quota/status` pool (e.g. the 5-hour or weekly window). */
export interface AcpQuotaMeter {
  meterId: string
  label: string
  usedPercent?: number
  resetsAt?: string
  status?: string
  used?: number
  limit?: number
  unit?: string
}

export interface AcpQuotaPool {
  poolId: string
  label: string
  description?: string
  state?: string
  meters: AcpQuotaMeter[]
}

/** Result of the local /status command: what the agent answered, per request. */
export interface ChatCliStatus {
  supported: boolean
  auth: AcpAuthStatus | null
  authError?: string
  quota: AcpQuotaPool[] | null
  quotaError?: string
  sessionStatus: string | null
  sessionStatusError?: string
}

/** Token counters summed from the prompt responses' `usage`. */
export interface ChatTokenUsage {
  inputTokens: number
  outputTokens: number
  cachedReadTokens: number
  cachedWriteTokens: number
  totalTokens: number
}

/** Session usage collected from `usage_update` notifications and prompt responses. */
export interface ChatSessionUsage {
  costAmount: number | null
  costCurrency: string | null
  contextUsed: number | null
  contextSize: number | null
  tokens: ChatTokenUsage
  turns: number
  updatedAt: string
}

/** A terminal login method the agent offers in its `initialize` answer. */
export interface ChatLoginMethod {
  id: string
  name: string
  description?: string
  command: string
  args: string[]
  shellCommand: string
}

/** An earlier user message of the chat that `/rewind` can return to. */
export interface ChatRewindPoint {
  cursorId: string
  messageId: string
  text: string
  createdAt: string
}

export interface ChatRewindResult {
  rewound: boolean
  reason?: string
  removedMessageIds: string[]
  chat?: AcpChatSummary
}

export interface ChatTurnDiffSummary {
  path: string
  added: number
  removed: number
  status: 'added' | 'modified'
  edits: number
}

export type ChatTurnStatus = 'completed' | 'running' | 'interrupted' | 'error' | 'pending'

export interface ChatTurnOutlineEntry {
  turnIndex: number
  userMessageId: string
  assistantMessageId?: string
  promptPreview: string
  createdAt: string
  completedAt?: string
  seconds?: number
  status: ChatTurnStatus
  toolCount: number
  modifiedFiles: ChatTurnDiffSummary[]
  outputPaths: string[]
}

export interface ChatSessionProjection {
  chatId: string
  version: number
  totalMessages: number
  turnCount: number
  turns: ChatTurnOutlineEntry[]
  deliverables: ChatTurnDiffSummary[]
}

export interface ChatTurnDiffFile extends ChatTurnDiffSummary {
  oldText: string
  newText: string
}

export interface ChatTurnDiffPayload {
  chatId: string
  messageId: string
  turnIndex: number
  promptPreview: string
  files: ChatTurnDiffFile[]
  outputPaths: string[]
}

export const SESSION_REFERENCE_MIME = 'application/x-agentboard-session'
export const SESSION_REFERENCE_SCHEME = 'agentboard-session://'

export function isSessionReferenceAttachment(
  att: Pick<ChatAttachment, 'path' | 'mime'>
): boolean {
  return (
    att.mime === SESSION_REFERENCE_MIME ||
    att.path.startsWith(SESSION_REFERENCE_SCHEME)
  )
}

export function parseSessionReferenceId(
  att: Pick<ChatAttachment, 'path' | 'mime'>
): string | null {
  if (!isSessionReferenceAttachment(att)) return null
  if (!att.path.startsWith(SESSION_REFERENCE_SCHEME)) return null
  const id = att.path.slice(SESSION_REFERENCE_SCHEME.length).trim()
  return id.length > 0 ? id : null
}

export function createSessionReferenceAttachment(
  chat: Pick<AcpChatSummary, 'id' | 'title'>
): ChatAttachment {
  return {
    id: `session:${chat.id}`,
    name: chat.title?.trim() || '引用会话',
    path: `${SESSION_REFERENCE_SCHEME}${chat.id}`,
    mime: SESSION_REFERENCE_MIME,
  }
}

export interface ChatSessionSnapshotExcerpt {
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  modifiedPaths?: string[]
}

export interface ChatSessionSnapshot {
  chatId: string
  title: string
  agentId: string
  cwd: string
  turnCount: number
  deliverables: ChatTurnDiffSummary[]
  excerpts: ChatSessionSnapshotExcerpt[]
  markdown: string
  truncated: boolean
}

export type SharedTaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled'

export interface SharedTaskItem {
  id: string
  chatId: string
  title: string
  description?: string
  status: SharedTaskStatus
  /** True when status === 'pending' and at least one blocker is not yet 'completed'. */
  blocked: boolean
  blockedBy: string[]
  owner?: string
  subagentTaskId?: string
  writeScopes?: string[]
  resultSummary?: string
  revision: number
  createdAt: string
  updatedAt: string
}

export type AutomationScheduleKind = 'cron' | 'once' | 'interval'
export type AutomationTargetMode = 'existing_chat' | 'new_chat'
export type AutomationRunStatus = 'running' | 'succeeded' | 'failed' | 'skipped'

export interface ScheduledAutomation {
  id: string
  systemUser: string
  slot?: string | null
  name: string
  prompt: string
  enabled: boolean
  scheduleKind: AutomationScheduleKind
  cronExpression?: string | null
  runAt?: string | null
  intervalSeconds?: number | null
  timezone?: string | null
  targetMode: AutomationTargetMode
  targetChatId?: string | null
  agentId: AcpAgentId
  cwd: string
  nextRunAt: string | null
  lastRunAt: string | null
  lastRunStatus: AutomationRunStatus | null
  lastError: string | null
  runCount: number
  createdAt: string
  updatedAt: string
}

export interface ScheduledAutomationRun {
  id: string
  automationId: string
  chatId: string | null
  status: AutomationRunStatus
  triggeredBy: 'schedule' | 'manual'
  startedAt: string
  finishedAt: string | null
  error: string | null
}

export type UsageRangePreset = 'cycle' | 'today' | '7d' | '30d' | 'all'

export type SeatQuotaAttributionMethod = 'direct' | 'proportional' | 'external'

export interface AcpUsageEventRecord {
  id: string
  systemUser: string
  slot: string
  chatId: string
  messageId: string | null
  agentId: string
  accountKey: string
  accountLabel: string
  model: string | null
  inputTokens: number
  outputTokens: number
  cachedReadTokens: number
  cachedWriteTokens: number
  totalTokens: number
  costAmount: number | null
  costCurrency: string | null
  quotaWeight: number
  createdAt: string
}

export interface AcpQuotaSampleRecord {
  id: string
  systemUser: string
  provider: string
  accountKey: string
  accountLabel: string
  windowId: string
  windowLabel: string
  usedPercent: number
  resetsAt: string | null
  sampledAt: string
}

export interface AcpSeatQuotaAttributionRecord {
  id: string
  systemUser: string
  slot: string
  slotLabel: string
  accountKey: string
  accountLabel: string
  provider: string
  windowId: string
  windowLabel: string
  resetsAt: string | null
  deltaPercent: number
  method: SeatQuotaAttributionMethod
  weightShare: number
  sampleId: string
  periodStart: string
  periodEnd: string
  createdAt: string
}

export interface AccountWindowSeatShare {
  slot: string
  slotLabel: string
  isExternal: boolean
  percent: number
  turns: number
  quotaWeight: number
}

export interface AccountWindowUsage {
  windowId: string
  windowLabel: string
  currentUsedPercent: number
  resetsAt: string | null
  totalAttributedPercent: number
  externalPercent: number
  remainingPercent: number
  segments: AccountWindowSeatShare[]
}

export interface SeatAccountUsageRow {
  slot: string
  slotLabel: string
  isExternal: boolean
  turns: number
  inputTokens: number
  outputTokens: number
  cachedReadTokens: number
  cachedWriteTokens: number
  totalTokens: number
  costAmount: number | null
  costCurrency: string | null
  windowPercents: Record<string, number>
  recentAttributions: AcpSeatQuotaAttributionRecord[]
}

export interface AccountUsageGroup {
  provider: string
  accountKey: string
  accountLabel: string
  plan: string | null
  lastSampledAt: string | null
  windows: AccountWindowUsage[]
  seats: SeatAccountUsageRow[]
  totalTokens: number
  totalCostAmount: number | null
  costCurrency: string | null
  totalTurns: number
}

export interface SeatUsageSummaryResponse {
  systemUser: string
  range: UsageRangePreset
  generatedAt: string
  accounts: AccountUsageGroup[]
}
