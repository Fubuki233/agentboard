// completionEventBroker.ts - Per-user feed of agent notifications.
//
// Events are "completion" (a turn finished) and "permission" (the agent is
// asking for input). Completions come from agent logs via recordCompletion();
// pane-status transitions only stand in for sessions without a turn log.
import type { AgentNotificationKind, Session } from '../shared/types'
import { getSessionSlotId } from '../shared/slots'

export interface CompletionEvent {
  id: number
  kind: AgentNotificationKind
  sessionId: string
  systemUser: string
  /** Workspace slot of the session; feeds can be narrowed to one slot. */
  slot: string
  title: string
  body: string
}

export interface CompletionEventFeed {
  cursor: number
  events: CompletionEvent[]
}

interface CompletionWaiter {
  systemUser: string
  slot?: string
  after: number
  resolve: (feed: CompletionEventFeed) => void
  timeout: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  onAbort?: () => void
}

type SessionOwnerResolver = (session: Session) => string

export interface CompletionEventBrokerOptions {
  maxEvents?: number
  /**
   * Log progress marker for a session, or null when it has no turn log. With
   * a marker, completions only come from recordCompletion(), and a repeated
   * permission prompt is announced only after the log has moved on.
   */
  logProgress?: (session: Session) => string | null
}

const DEFAULT_BODY: Record<AgentNotificationKind, string> = {
  completion: 'The agent finished its current work cycle.',
  permission: 'The agent is waiting for your input.',
}

export class CompletionEventBroker {
  private readonly statuses = new Map<string, Session['status']>()
  private readonly permissionProgress = new Map<string, string>()
  private readonly events: CompletionEvent[] = []
  private readonly waiters = new Set<CompletionWaiter>()
  private readonly listeners = new Set<(event: CompletionEvent) => void>()
  private readonly maxEvents: number
  private readonly logProgress: (session: Session) => string | null
  private nextId = 1

  constructor(options: CompletionEventBrokerOptions = {}) {
    this.maxEvents = options.maxEvents ?? 512
    this.logProgress = options.logProgress ?? (() => null)
  }

  observeSession(session: Session, systemUser: string): void {
    const sessionKey = this.sessionKey(session.id, systemUser)
    const previous = this.statuses.get(sessionKey)
    this.statuses.set(sessionKey, session.status)
    if (previous === undefined || previous === session.status) return

    const progress = this.logProgress(session)
    if (session.status === 'permission') {
      // Scrolling or redraws can flip a visible prompt to working and back;
      // only a prompt reached after new log output is a new request.
      if (progress !== null && this.permissionProgress.get(sessionKey) === progress) return
      if (progress !== null) this.permissionProgress.set(sessionKey, progress)
      this.record('permission', session, systemUser)
    } else if (previous === 'working' && session.status === 'waiting' && progress === null) {
      this.record('completion', session, systemUser)
    }
  }

  /** A turn finished according to the session's agent log. */
  recordCompletion(session: Session, systemUser: string): void {
    this.record('completion', session, systemUser)
  }

  onEvent(listener: (event: CompletionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private record(kind: AgentNotificationKind, session: Session, systemUser: string): void {
    const event: CompletionEvent = {
      id: this.nextId++,
      kind,
      sessionId: session.id,
      systemUser,
      slot: getSessionSlotId(session),
      title: session.agentSessionName?.trim() || session.name.trim() || 'Agentboard',
      body: session.activitySummary?.trim() || DEFAULT_BODY[kind],
    }
    this.events.push(event)
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents)
    }
    for (const listener of this.listeners) listener(event)
    this.flushWaiters()
  }

  observeSessions(sessions: Session[], resolveOwner: SessionOwnerResolver): void {
    const activeKeys = new Set<string>()
    for (const session of sessions) {
      const systemUser = resolveOwner(session)
      activeKeys.add(this.sessionKey(session.id, systemUser))
      this.observeSession(session, systemUser)
    }
    for (const sessionKey of this.statuses.keys()) {
      if (!activeKeys.has(sessionKey)) {
        this.statuses.delete(sessionKey)
        this.permissionProgress.delete(sessionKey)
      }
    }
  }

  /** Events for one system user, optionally narrowed to a workspace slot. */
  read(systemUser: string, after?: number, slot?: string): CompletionEventFeed {
    const cursor = this.nextId - 1
    if (after === undefined) return { cursor, events: [] }
    return {
      cursor,
      events: this.events.filter(
        (event) =>
          event.systemUser === systemUser &&
          (slot === undefined || event.slot === slot) &&
          event.id > after
      ),
    }
  }

  wait(
    systemUser: string,
    after: number,
    signal?: AbortSignal,
    timeoutMs = 25_000,
    slot?: string
  ): Promise<CompletionEventFeed> {
    const immediate = this.read(systemUser, after, slot)
    if (immediate.events.length > 0 || after > immediate.cursor || signal?.aborted) {
      return Promise.resolve(immediate)
    }

    return new Promise((resolve) => {
      const waiter: CompletionWaiter = {
        systemUser,
        slot,
        after,
        resolve,
        timeout: setTimeout(() => this.finishWaiter(waiter), timeoutMs),
        signal,
      }
      if (signal) {
        waiter.onAbort = () => this.finishWaiter(waiter)
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.waiters.add(waiter)
    })
  }

  private flushWaiters(): void {
    for (const waiter of Array.from(this.waiters)) {
      if (this.read(waiter.systemUser, waiter.after, waiter.slot).events.length > 0) {
        this.finishWaiter(waiter)
      }
    }
  }

  private finishWaiter(waiter: CompletionWaiter): void {
    if (!this.waiters.delete(waiter)) return
    clearTimeout(waiter.timeout)
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
    waiter.resolve(this.read(waiter.systemUser, waiter.after, waiter.slot))
  }

  private sessionKey(sessionId: string, systemUser: string): string {
    return `${systemUser}\u0000${sessionId}`
  }
}
