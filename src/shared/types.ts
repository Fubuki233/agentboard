// History sessions lookback limits (in hours)
export const HISTORY_MAX_AGE_MIN_HOURS = 1
export const HISTORY_MAX_AGE_MAX_HOURS = 168 // 7 days

export type SessionStatus = 'working' | 'waiting' | 'permission' | 'unknown'

export type SessionSource = 'managed' | 'external'
export type AgentType = 'claude' | 'claude-rp' | 'codex' | 'pi'
export type AgentTransport = 'legacy-tui' | 'codex-app-server'
export type ClipboardOfferSource = 'tmux-buffer' | 'osc52'
export type SessionKillSource =
  | 'keyboard_shortcut'
  | 'session_list_context_menu'
  | 'terminal_confirm_modal'
  | 'unknown'
export type TerminalErrorCode =
  | 'ERR_INVALID_WINDOW'
  | 'ERR_SESSION_CREATE_FAILED'
  | 'ERR_START_TIMEOUT'
  | 'ERR_TMUX_ATTACH_FAILED'
  | 'ERR_TMUX_SWITCH_FAILED'
  | 'ERR_TTY_DISCOVERY_TIMEOUT'
  | 'ERR_NOT_READY'

export interface Session {
  id: string
  name: string
  tmuxWindow: string
  projectPath: string
  status: SessionStatus
  lastActivity: string
  createdAt: string
  agentType?: AgentType
  /** How this session exchanges messages with its agent. */
  transport?: AgentTransport
  /** Codex App Server thread persisted on the backing tmux window. */
  agentThreadId?: string
  /** Unix socket used by the non-TUI Codex App Server process. */
  appServerSocket?: string
  source: SessionSource
  host?: string
  remote?: boolean
  /** Unix account that owns the tmux server backing this session. */
  systemUser?: string
  command?: string
  /** Persisted command used to launch the agent, including model flags. */
  launchCommand?: string
  /** Concrete model reported by the agent's structured session log. */
  model?: string
  agentSessionId?: string
  agentSessionName?: string
  logFilePath?: string
  lastUserMessage?: string
  /** Sanitized tail of the latest pane output, used for completion notifications. */
  activitySummary?: string
  isPinned?: boolean
}

export type AgentConversationItemKind =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'plan'
  | 'command'
  | 'file-change'
  | 'tool'
  | 'notice'

export interface AgentConversationItem {
  id: string
  kind: AgentConversationItemKind
  title?: string
  content: string
  status?: string
}

export interface AgentModelOption {
  id: string
  name: string
  description?: string
  isDefault?: boolean
}

export interface AgentInputQuestion {
  id: string
  header: string
  question: string
  options?: Array<{ label: string; description?: string }>
  allowOther?: boolean
  secret?: boolean
}

export interface AgentApprovalRequest {
  requestId: string
  kind: 'command' | 'file-change' | 'user-input'
  title: string
  detail?: string
  questions?: AgentInputQuestion[]
}

export interface AgentConversationSnapshot {
  sessionId: string
  threadId: string
  /** Monotonic runtime revision used to detect and repair missed pushes. */
  revision?: number
  model?: string
  models: AgentModelOption[]
  status: 'connecting' | 'ready' | 'working' | 'error'
  activeTurnId?: string
  items: AgentConversationItem[]
  pendingRequests: AgentApprovalRequest[]
  error?: string
}

/** One raw App Server text increment, forwarded without snapshot batching. */
export interface AgentConversationDelta {
  sessionId: string
  itemId: string
  kind: AgentConversationItemKind
  delta: string
  revision?: number
}

export interface AgentAttachment {
  path: string
  name?: string
  mediaType?: string
}

export interface AgentSession {
  sessionId: string
  logFilePath: string
  projectPath: string
  agentType: AgentType
  displayName: string
  createdAt: string
  lastActivityAt: string
  isActive: boolean
  host?: string
  lastUserMessage?: string
  isPinned?: boolean
  lastResumeError?: string
}

export interface HostStatus {
  host: string
  ok: boolean
  lastUpdated: string
  error?: string
}

// Directory browser types
export interface DirectoryEntry {
  name: string
  path: string
}

export interface DirectoryListing {
  path: string
  parent: string | null
  directories: DirectoryEntry[]
  truncated: boolean
}

export interface DirectoryErrorResponse {
  error: 'invalid_path' | 'forbidden' | 'not_found' | 'internal_error'
  message: string
}

export type ManagedFileKind = 'file' | 'directory'

export interface ManagedFileEntry {
  name: string
  path: string
  kind: ManagedFileKind
  size: number
  modifiedAt: string
  hidden: boolean
}

export interface ManagedFileListing {
  root: string
  path: string
  parent: string | null
  entries: ManagedFileEntry[]
  truncated: boolean
}

export type ServerMessage =
  | { type: 'sessions'; sessions: Session[] }
  | { type: 'session-update'; session: Session }
  | { type: 'session-created'; session: Session }
  | { type: 'session-removed'; sessionId: string }
  | { type: 'host-status'; hosts: HostStatus[] }
  | { type: 'agent-sessions'; active: AgentSession[]; hibernating: AgentSession[]; history: AgentSession[] }
  | { type: 'agent-sessions-active'; active: AgentSession[] }
  | { type: 'session-orphaned'; session: AgentSession; supersededBy?: string }
  | { type: 'session-activated'; session: AgentSession; window: string }
  | { type: 'session-wake-result'; sessionId: string; ok: boolean; session?: Session; error?: WakeError }
  | {
      type: 'session-hibernate-result'
      sessionId: string
      ok: boolean
      session?: AgentSession
      error?: string
    }
  | { type: 'session-move-to-history-result'; sessionId: string; ok: boolean; session?: AgentSession; error?: string }
  | { type: 'terminal-output'; sessionId: string; data: string }
  | {
      type: 'terminal-error'
      sessionId: string | null
      code: TerminalErrorCode
      message: string
      retryable: boolean
    }
  | { type: 'terminal-ready'; sessionId: string }
  | { type: 'agent-snapshot'; snapshot: AgentConversationSnapshot }
  | { type: 'agent-delta'; delta: AgentConversationDelta }
  | { type: 'agent-request'; sessionId: string; request: AgentApprovalRequest }
  | {
      type: 'clipboard-offer'
      sessionId: string
      text: string
      source: ClipboardOfferSource
    }
  | {
      type: 'tmux-copy-mode-status'
      sessionId: string
      inCopyMode: boolean
      // Fullscreen-app (Claude /tui no-flicker) detection, per-pane.
      // altScreen: pane is showing the alternate screen buffer (#{alternate_on}).
      // appMouse: the in-pane app has requested mouse tracking (#{mouse_any_flag}).
      // When appMouse is true the app owns the mouse, so the client must NOT
      // hijack wheel/clicks into tmux copy-mode. Optional for back-compat.
      altScreen?: boolean
      appMouse?: boolean
    }
  | { type: 'server-config'; remoteAllowControl: boolean; remoteAllowAttach: boolean; hostLabel: string; preferWindowName: boolean; clientLogLevel?: string; systemUsers?: string[]; systemUser?: string }
  | { type: 'pong'; seq?: number }
  | { type: 'error'; message: string }
  | { type: 'kill-failed'; sessionId: string; message: string }

export interface WakeError {
  code: 'NOT_FOUND' | 'ALREADY_ACTIVE' | 'WAKE_FAILED' | 'WAKE_IN_PROGRESS'
  message: string
}

export type ClientMessage =
  | {
      type: 'terminal-attach'
      sessionId: string
      tmuxTarget?: string
      cols?: number
      rows?: number
    }
  | { type: 'terminal-detach'; sessionId: string }
  | {
      type: 'terminal-input'
      sessionId: string
      data: string
      /** Exit tmux copy-mode before delivering this control key. */
      exitCopyMode?: boolean
    }
  // Pasted text delivered as a single bracketed paste (via tmux paste-buffer),
  // so multi-line content isn't auto-submitted line-by-line by the pane's app.
  | { type: 'terminal-paste'; sessionId: string; data: string }
  // Composer message delivered as one bracketed paste and then submitted.
  | { type: 'terminal-submit'; sessionId: string; data: string }
  | { type: 'terminal-resize'; sessionId: string; cols: number; rows: number }
  | {
      type: 'session-create'
      projectPath: string
      name?: string
      command?: string
      host?: string
      transport?: AgentTransport
    }
  | { type: 'agent-attach'; sessionId: string }
  | { type: 'agent-detach'; sessionId: string }
  | { type: 'agent-sync'; sessionId: string; revision?: number }
  | {
      type: 'agent-turn-start'
      sessionId: string
      text: string
      attachments?: AgentAttachment[]
      model?: string
      /** Stable id used to reconcile the optimistic bubble with App Server. */
      clientUserMessageId?: string
    }
  | { type: 'agent-turn-interrupt'; sessionId: string }
  | {
      type: 'agent-request-response'
      sessionId: string
      requestId: string
      decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel'
      answers?: Record<string, string[]>
    }
  | { type: 'session-kill'; sessionId: string; source?: SessionKillSource }
  | { type: 'session-rename'; sessionId: string; newName: string }
  | { type: 'session-refresh' }
  | { type: 'tmux-cancel-copy-mode'; sessionId: string }
  | { type: 'tmux-check-copy-mode'; sessionId: string }
  | { type: 'session-wake'; sessionId: string }
  | { type: 'session-hibernate'; sessionId: string }
  | { type: 'session-move-to-history'; sessionId: string }
  | { type: 'ping'; seq?: number }

/** Diagnostic metadata attached to parsed ServerMessages by useWebSocket. */
export interface DiagnosticMeta {
  _parseMs: number
  _rawLength: number
}

/** A ServerMessage with diagnostic timing metadata from the WebSocket layer. */
export type ServerMessageWithDiagnostics = ServerMessage & DiagnosticMeta

// Typed function signatures for client-side messaging
export type SendClientMessage = (message: ClientMessage) => void
export type SubscribeServerMessage = (listener: (message: ServerMessage) => void) => () => void
