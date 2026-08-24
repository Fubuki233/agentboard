import type { Session } from '../shared/types'

export interface CompletionEvent {
  id: number
  sessionId: string
  systemUser: string
  title: string
  body: string
}

export interface CompletionEventFeed {
  cursor: number
  events: CompletionEvent[]
}

interface CompletionWaiter {
  systemUser: string
  after: number
  resolve: (feed: CompletionEventFeed) => void
  timeout: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  onAbort?: () => void
}

type SessionOwnerResolver = (session: Session) => string

export class CompletionEventBroker {
  private readonly statuses = new Map<string, Session['status']>()
  private readonly events: CompletionEvent[] = []
  private readonly waiters = new Set<CompletionWaiter>()
  private nextId = 1

  constructor(private readonly maxEvents = 512) {}

  observeSession(session: Session, systemUser: string): void {
    const sessionKey = this.sessionKey(session.id, systemUser)
    const previous = this.statuses.get(sessionKey)
    this.statuses.set(sessionKey, session.status)
    if (previous !== 'working' || session.status !== 'waiting') return

    this.events.push({
      id: this.nextId++,
      sessionId: session.id,
      systemUser,
      title: session.agentSessionName?.trim() || session.name.trim() || 'Agentboard',
      body: session.activitySummary?.trim() || 'The agent finished its current work cycle.',
    })
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents)
    }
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
      if (!activeKeys.has(sessionKey)) this.statuses.delete(sessionKey)
    }
  }

  read(systemUser: string, after?: number): CompletionEventFeed {
    const cursor = this.nextId - 1
    if (after === undefined) return { cursor, events: [] }
    return {
      cursor,
      events: this.events.filter(
        (event) => event.systemUser === systemUser && event.id > after
      ),
    }
  }

  wait(
    systemUser: string,
    after: number,
    signal?: AbortSignal,
    timeoutMs = 25_000
  ): Promise<CompletionEventFeed> {
    const immediate = this.read(systemUser, after)
    if (immediate.events.length > 0 || after > immediate.cursor || signal?.aborted) {
      return Promise.resolve(immediate)
    }

    return new Promise((resolve) => {
      const waiter: CompletionWaiter = {
        systemUser,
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
      if (this.read(waiter.systemUser, waiter.after).events.length > 0) {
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
    waiter.resolve(this.read(waiter.systemUser, waiter.after))
  }

  private sessionKey(sessionId: string, systemUser: string): string {
    return `${systemUser}\u0000${sessionId}`
  }
}
