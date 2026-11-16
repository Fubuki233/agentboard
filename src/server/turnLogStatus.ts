// turnLogStatus.ts - Session status from the agent's turn log, when it has one.
//
// Pane inference calls a session "waiting" whenever its screen stops changing
// for a few seconds: model think pauses, quiet tool runs, redraws after an
// interrupt. Sessions with a local Claude/Codex log instead follow the log's
// turn markers, and fall back to the pane when the log cannot be trusted.
import type { Session, SessionStatus } from '../shared/types'
import type { TurnSnapshot } from './turnCompletionTracker'

// An open turn with no log writes for this long may belong to an agent that
// crashed or was killed mid-turn, so the pane decides again. Quiet tool runs
// leave the log untouched for 10 minutes or more, so this stays generous.
export const STALE_TURN_MS = 30 * 60_000

export function resolveTurnStatus(
  paneStatus: SessionStatus,
  turn: TurnSnapshot | null,
  now: number,
  backgroundWork = false
): SessionStatus {
  if (!turn) return paneStatus
  // Prompts only appear mid-turn; after a turn they are quoted transcript text
  if (!turn.open) return backgroundWork ? 'working' : 'waiting'
  if (paneStatus === 'permission') return 'permission'
  return now - turn.writtenAt < STALE_TURN_MS ? 'working' : paneStatus
}

export interface TurnLogStatusOptions {
  /** Local turn log of a session, or null when it has none. */
  logPath: (session: Session) => string | null
  turn: (logPath: string) => TurnSnapshot | null
  /**
   * Whether the agent itself reports a dialog waiting on the user; undefined
   * when it does not say. It replaces the guess made from the pane.
   */
  awaitingUser?: (session: Session) => boolean | undefined
}

export class TurnLogStatus {
  // Last pane-inferred status per session, kept for re-resolving between refreshes
  private readonly paneStatus = new Map<string, SessionStatus>()

  constructor(private readonly options: TurnLogStatusOptions) {}

  /** Overlays log-based status on a full refresh of pane-inferred sessions. */
  apply(sessions: Session[], now = Date.now()): Session[] {
    const live = new Set<string>()
    const result = sessions.map((session) => {
      live.add(session.id)
      if (!this.options.logPath(session)) {
        this.paneStatus.delete(session.id)
        const status = this.withAgentReport(session, session.status)
        return status === session.status ? session : { ...session, status }
      }
      this.paneStatus.set(session.id, session.status)
      const status = this.resolve(session, now)
      const backgroundOnly = this.backgroundOnly(session)
      return status === session.status && backgroundOnly === Boolean(session.backgroundOnly)
        ? session
        : { ...session, status, backgroundOnly }
    })
    for (const id of this.paneStatus.keys()) {
      if (!live.has(id)) this.paneStatus.delete(id)
    }
    return result
  }

  /** Whether the agent's turn has ended while background work continues. */
  backgroundOnly(session: Session): boolean {
    const logPath = this.options.logPath(session)
    const turn = logPath ? this.options.turn(logPath) : null
    return turn ? session.backgroundWork === true && !turn.open : session.backgroundOnly === true
  }

  /** The pane's guess, corrected by what the agent reports about open dialogs. */
  private withAgentReport(session: Session, paneStatus: SessionStatus): SessionStatus {
    const awaiting = this.options.awaitingUser?.(session)
    if (awaiting === true) return 'permission'
    // The pane matched prompt-like text the agent says is not an open dialog
    if (awaiting === false && paneStatus === 'permission') return 'waiting'
    return paneStatus
  }

  /** Status of a registry session, from its log and its last pane status. */
  resolve(session: Session, now = Date.now()): SessionStatus {
    const logPath = this.options.logPath(session)
    const paneStatus = this.withAgentReport(session, this.paneStatus.get(session.id) ?? session.status)
    return logPath
      ? resolveTurnStatus(paneStatus, this.options.turn(logPath), now, session.backgroundWork === true)
      : paneStatus
  }
}
