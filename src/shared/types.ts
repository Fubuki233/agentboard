import type { PortEntry, PortForwardConfig } from './portForward'

// History sessions lookback limits (in hours)
export const HISTORY_MAX_AGE_MIN_HOURS = 1
export const HISTORY_MAX_AGE_MAX_HOURS = 720 // 30 days
// History reaches back this far unless changed in settings; ended sessions
// mostly hibernate, so a short window often left History empty.
export const HISTORY_MAX_AGE_DEFAULT_HOURS = 720

export type SessionStatus = 'working' | 'waiting' | 'permission' | 'unknown'

/** Why a notification fires: a finished turn, or the agent asking for input. */
export type AgentNotificationKind = 'completion' | 'permission'

export type SessionSource = 'managed' | 'external'
export type AgentType = 'claude' | 'claude-rp' | 'codex' | 'pi' | 'agy' | 'dsh'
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
  source: SessionSource
  host?: string
  remote?: boolean
  /** Unix account that owns the tmux server backing this session. */
  systemUser?: string
  /** Workspace slot that created the window; absent means the default slot. */
  slot?: string
  command?: string
  /** Concrete model parsed from the native agent TUI. */
  model?: string
  /** Active reasoning effort parsed from the native Codex TUI. */
  reasoningEffort?: string
  /** Active model service tier; Codex uses `priority` for fast mode. */
  serviceTier?: string
  agentSessionId?: string
  agentSessionName?: string
  logFilePath?: string
  lastUserMessage?: string
  /** Sanitized tail of the latest pane output, used for completion notifications. */
  activitySummary?: string
  /** The agent's footer reports commands still running in the background. */
  backgroundWork?: boolean
  /** The agent's turn is over and only background work keeps it running. */
  backgroundOnly?: boolean
  isPinned?: boolean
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
  /** Workspace slot of the window this log ran in; absent means the default slot. */
  slot?: string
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
  error: 'invalid_path' | 'forbidden' | 'not_found' | 'conflict' | 'internal_error'
  message: string
}

export interface DirectoryCreateResponse {
  path: string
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

export interface DiskUsage {
  mount: string
  totalBytes: number
  usedBytes: number
}

/** A host reading. A section is null when its source could not be read. */
export interface SystemMetrics {
  sampledAt: number
  cpu: { percent: number; cores: number; load: [number, number, number] } | null
  memory: {
    totalBytes: number
    usedBytes: number
    availableBytes: number
    cacheBytes: number
    swapTotalBytes: number
    swapUsedBytes: number
  } | null
  disks: DiskUsage[] | null
  /** Bytes per second over physical interfaces; null until two samples exist. */
  network?: NetworkRate | null
  /** One entry per NVIDIA GPU; null when the host has none or nvidia-smi failed. */
  gpus?: GpuReading[] | null
}

export interface NetworkRate {
  rxBytesPerSec: number
  txBytesPerSec: number
}

export interface GpuReading {
  index: number
  name: string
  utilPercent: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  temperatureC: number | null
  powerW: number | null
  powerLimitW: number | null
  coreClockMhz: number | null
  coreClockMaxMhz: number | null
  memClockMhz: number | null
  memClockMaxMhz: number | null
}

export type MonitorHostSource = 'local' | 'env' | 'manual'

/** A machine the resource monitor samples: this server, or one reached over SSH. */
export interface MonitorHost {
  id: string
  name: string
  target: string
  port: number
  source: MonitorHostSource
}

export type MonitorHostStatus = 'ok' | 'connecting' | 'error' | 'idle'

export interface MonitorHostState extends MonitorHost {
  status: MonitorHostStatus
  error?: string
  lastSampleAt?: number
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
  /** Diagnostics: asks the browser to report its visible terminal rows. */
  | { type: 'terminal-debug-dump-request' }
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
      historySize?: number
      scrollPosition?: number
      paneHeight?: number
    }
  | { type: 'server-config'; remoteAllowControl: boolean; remoteAllowAttach: boolean; hostLabel: string; preferWindowName: boolean; clientLogLevel?: string; systemUsers?: string[]; systemUser?: string; slot?: string }
  | { type: 'pong'; seq?: number }
  // Plain-text pane contents (scrollback + screen) for the mobile select-text sheet.
  | { type: 'terminal-text'; sessionId: string; ok: boolean; text?: string }
  | {
      type: 'agent-notification'
      kind: AgentNotificationKind
      sessionId: string
      systemUser: string
      slot?: string
      title: string
      body: string
    }
  | {
      type: 'chat-status'
      chatId: string
      systemUser: string
      slot?: string
      liveStatus: 'idle' | 'running' | 'waiting'
      activeBackgroundTaskCount?: number
      updatedAt?: string
    }
  | { type: 'error'; message: string }
  | { type: 'session-peek-result'; sessionId: string; text: string; hash: string }
  | { type: 'system-metrics'; metrics: SystemMetrics }
  | { type: 'monitor-hosts'; hosts: MonitorHostState[] }
  | { type: 'host-metrics'; hostId: string; metrics: SystemMetrics }
  | { type: 'port-forwards'; ports: PortEntry[]; config: PortForwardConfig }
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
  /** Frees a pane's terminal; the message names it with `channel`. */
  | { type: 'terminal-channel-close' }
  | {
      type: 'terminal-input'
      sessionId: string
      data: string
      /** Exit tmux copy-mode before delivering this control key. */
      exitCopyMode?: boolean
    }
  // Pasted text delivered as a single bracketed paste (via tmux paste-buffer),
  // so multi-line content isn't auto-submitted line-by-line by the pane's app.
  | {
      type: 'terminal-paste'
      sessionId: string
      data: string
      /** Exit tmux copy-mode before pasting so dropped paths are not swallowed. */
      exitCopyMode?: boolean
    }
  | { type: 'terminal-resize'; sessionId: string; cols: number; rows: number }
  /** Answer a yes/no agent approval without attaching a terminal. */
  | { type: 'session-quick-reply'; sessionId: string; action: 'allow' | 'deny' }
  /** Read-only snapshot of a pane, without attaching or resizing it. */
  | { type: 'session-peek'; sessionId: string; knownHash?: string }
  | {
      type: 'session-create'
      projectPath: string
      name?: string
      command?: string
      host?: string
    }
  | { type: 'session-kill'; sessionId: string; source?: SessionKillSource }
  | { type: 'session-rename'; sessionId: string; newName: string }
  | { type: 'session-refresh' }
  | { type: 'tmux-cancel-copy-mode'; sessionId: string }
  | { type: 'tmux-check-copy-mode'; sessionId: string }
  | { type: 'tmux-capture-text'; sessionId: string }
  | { type: 'tmux-scroll-to'; sessionId: string; position: number }
  | { type: 'session-wake'; sessionId: string }
  | { type: 'session-hibernate'; sessionId: string }
  | { type: 'session-move-to-history'; sessionId: string }
  /** Move a running session into another workspace slot of the same server user. */
  | { type: 'session-move-slot'; sessionId: string; slot: string }
  | { type: 'ping'; seq?: number }
  | {
      type: 'terminal-debug-dump'
      sessionId: string | null
      rows: string[]
      cols: number
      cursorX: number
      cursorY: number
      bufferType: string
      webgl: boolean
    }

/** Diagnostic metadata attached to parsed ServerMessages by useWebSocket. */
export interface DiagnosticMeta {
  _parseMs: number
  _rawLength: number
}

/** A ServerMessage with diagnostic timing metadata from the WebSocket layer. */
export type ServerMessageWithDiagnostics = ServerMessage & DiagnosticMeta

// Typed function signatures for client-side messaging
/**
 * Names which terminal on a shared connection a message is for. Each terminal
 * pane is a channel; messages without one belong to the page's own terminal.
 */
export type TerminalChannel = { channel?: string }
export type ClientEnvelope = ClientMessage & TerminalChannel
export type ServerEnvelope = ServerMessage & TerminalChannel

export type SendClientMessage = (message: ClientMessage) => void
export type SubscribeServerMessage = (listener: (message: ServerMessage) => void) => () => void

export type QuotaProviderId = 'claude' | 'codex' | 'agy'

export type SubscriptionQuotaStatus =
  | 'ok'
  | 'rate_limited'
  | 'not_logged_in'
  | 'unavailable'
  | 'error'

export interface SubscriptionQuotaWindow {
  id: string
  label: string
  usedPercent: number | null
  remainingPercent: number | null
  resetsAt?: string | null
  windowMinutes?: number | null
}

export interface SubscriptionQuotaProvider {
  provider: QuotaProviderId
  status: SubscriptionQuotaStatus
  plan?: string | null
  accountKey?: string | null
  accountLabel?: string | null
  windows: SubscriptionQuotaWindow[]
  note?: string | null
  error?: string | null
  source?: string
  fetchedAt: string
}

export interface SubscriptionQuotasResponse {
  systemUser: string
  fetchedAt: string
  providers: Record<QuotaProviderId, SubscriptionQuotaProvider>
}
