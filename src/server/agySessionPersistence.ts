/**
 * agySessionPersistence.ts - Persists live Antigravity CLI (`agy`) tmux windows
 * into `agent_sessions` so they survive machine reboots via auto-resume and
 * participate in Hibernating / History / Wake flows just like Claude and Codex.
 */

import type { Session } from '../shared/types'
import type { AgySessionSummary } from './agySessionTitles'
import type { AgentSessionRecord, SessionDatabase } from './db'
import type { WindowLogVerificationResult } from './logMatcher'

export interface ReconcileLiveAgySessionInput {
  db: SessionDatabase
  session: Session
  agySummary: AgySessionSummary | null
  activeMap: Map<string, AgentSessionRecord>
  getConversationDbPath: (conversationId: string) => string
  resolveDisplayName: (record: AgentSessionRecord) => string
}

export interface ReconcileLiveAgySessionResult {
  session: Session
  dormantChanged: boolean
  orphaned: AgentSessionRecord[]
}

function hydrateSessionFromAgyRecord(
  session: Session,
  record: AgentSessionRecord,
  agySummary: AgySessionSummary | null,
  resolveDisplayName: (record: AgentSessionRecord) => string
): Session {
  return {
    ...session,
    agentType: 'agy',
    agentSessionId: record.sessionId,
    agentSessionName: agySummary?.title || resolveDisplayName(record),
    logFilePath: record.logFilePath,
    lastUserMessage:
      agySummary?.preview || record.lastUserMessage || session.lastUserMessage,
    lastActivity: record.lastActivityAt || session.lastActivity,
    createdAt: record.createdAt || session.createdAt,
    isPinned: record.isPinned,
  }
}

/**
 * Reconciles a live local `agy` tmux window against the `agent_sessions` table.
 *
 * - When `agySummary` identifies the live conversation, inserts or updates the
 *   DB row bound to `session.tmuxWindow` (orphaning any stale owner of the
 *   window if the user switched conversations in place).
 * - While `agy` is still booting and `agySummary` is null, preserves any
 *   existing `agy` DB binding on the window (e.g., right after `handleSessionWake`).
 */
export function reconcileLiveAgySession({
  db,
  session,
  agySummary,
  activeMap,
  getConversationDbPath,
  resolveDisplayName,
}: ReconcileLiveAgySessionInput): ReconcileLiveAgySessionResult {
  const orphaned: AgentSessionRecord[] = []
  let dormantChanged = false
  const existingByWindow = activeMap.get(session.tmuxWindow)

  if (!agySummary) {
    if (existingByWindow && existingByWindow.agentType !== 'agy') {
      const orphanedRecord = db.orphanSession(existingByWindow.sessionId)
      if (orphanedRecord) orphaned.push(orphanedRecord)
      activeMap.delete(session.tmuxWindow)
      return { session, dormantChanged: true, orphaned }
    }
    if (existingByWindow && existingByWindow.agentType === 'agy') {
      const windowSlot = session.slot ?? null
      const patch: Partial<AgentSessionRecord> = {}
      if (existingByWindow.displayName !== session.name) {
        patch.displayName = session.name
      }
      if (existingByWindow.slot !== windowSlot) {
        patch.slot = windowSlot
      }
      const record =
        Object.keys(patch).length > 0
          ? db.updateSession(existingByWindow.sessionId, patch) ?? existingByWindow
          : existingByWindow
      activeMap.set(session.tmuxWindow, record)
      return {
        session: hydrateSessionFromAgyRecord(session, record, null, resolveDisplayName),
        dormantChanged,
        orphaned,
      }
    }
    return { session, dormantChanged: false, orphaned }
  }

  const conversationId = agySummary.conversationId
  const logFilePath = getConversationDbPath(conversationId)
  const windowSlot = session.slot ?? null

  // If another session currently claims this tmux window, release it before
  // binding the active agy conversation (unique index on current_window).
  const currentOwner = existingByWindow ?? db.getSessionByWindow(session.tmuxWindow)
  if (currentOwner && currentOwner.sessionId !== conversationId) {
    const orphanedRecord = db.orphanSession(currentOwner.sessionId, {
      hibernate: currentOwner.agentType !== 'agy',
    })
    if (orphanedRecord) orphaned.push(orphanedRecord)
    activeMap.delete(session.tmuxWindow)
    dormantChanged = true
  }

  const existing =
    db.getSessionById(conversationId) ?? db.getSessionByLogPath(logFilePath)
  const nowIso = new Date().toISOString()
  const projectPath = session.projectPath || existing?.projectPath || ''
  const lastActivityAt = session.lastActivity || existing?.lastActivityAt || nowIso
  const lastUserMessage =
    agySummary.preview || existing?.lastUserMessage || session.lastUserMessage || null
  const launchCommand = session.command || existing?.launchCommand || 'agy'

  let record: AgentSessionRecord
  if (!existing) {
    record = db.insertSession({
      sessionId: conversationId,
      logFilePath,
      projectPath,
      slug: null,
      agentType: 'agy',
      displayName: session.name,
      createdAt: session.createdAt || lastActivityAt,
      lastActivityAt,
      lastUserMessage,
      currentWindow: session.tmuxWindow,
      isPinned: false,
      lastResumeError: null,
      wakeStartedAt: null,
      lastKnownLogSize: null,
      isCodexExec: false,
      launchCommand,
      slot: windowSlot,
    })
    dormantChanged = true
  } else {
    const wasDormant = existing.currentWindow === null
    const patch: Partial<AgentSessionRecord> = {}
    if (existing.currentWindow !== session.tmuxWindow) {
      patch.currentWindow = session.tmuxWindow
    }
    if (existing.displayName !== session.name) {
      patch.displayName = session.name
    }
    if (projectPath && existing.projectPath !== projectPath) {
      patch.projectPath = projectPath
    }
    if (existing.slot !== windowSlot) {
      patch.slot = windowSlot
    }
    if (lastUserMessage !== existing.lastUserMessage) {
      patch.lastUserMessage = lastUserMessage
    }
    if (launchCommand && existing.launchCommand !== launchCommand) {
      patch.launchCommand = launchCommand
    }
    if (existing.lastResumeError !== null) {
      patch.lastResumeError = null
    }
    if (existing.wakeStartedAt !== null) {
      patch.wakeStartedAt = null
    }
    if (lastActivityAt > existing.lastActivityAt) {
      patch.lastActivityAt = lastActivityAt
    }

    record =
      Object.keys(patch).length > 0
        ? db.updateSession(existing.sessionId, patch) ?? existing
        : existing
    if (wasDormant) {
      dormantChanged = true
    }
  }

  activeMap.set(session.tmuxWindow, record)
  return {
    session: hydrateSessionFromAgyRecord(session, record, agySummary, resolveDisplayName),
    dormantChanged,
    orphaned,
  }
}

/**
 * Startup verification for persisted `agy` sessions.
 *
 * `agy` conversations are stored in SQLite DBs rather than Claude/Codex JSONL
 * files, so ripgrep log matching cannot verify them. Instead, verify that the
 * bound tmux window is still an `agy` window (or matches the persisted display
 * name while booting).
 */
export function verifyAgyWindowAssociation(
  agentSession: Pick<AgentSessionRecord, 'displayName'>,
  window: Pick<Session, 'agentType' | 'name'> | undefined
): { verification: WindowLogVerificationResult; nameMatches: boolean } {
  const nameMatches = Boolean(window && window.name === agentSession.displayName)
  if (window && (window.agentType === 'agy' || nameMatches)) {
    return {
      verification: { status: 'verified', bestMatch: null },
      nameMatches,
    }
  }
  return {
    verification: { status: 'inconclusive', bestMatch: null, reason: 'no_match' },
    nameMatches,
  }
}

/**
 * Strips agy-specific resume/continue flags from a stored launch command so
 * `injectResumeFlags` does not emit duplicate `--conversation` or `--continue`
 * flags when waking a previously resumed `agy` session.
 */
export function stripAgyResumeFlags(flags: string): string {
  const arg = /(?:"[^"]*"|'[^']*'|\S+)/
  return flags
    .replace(new RegExp(`(?:--conversation|-r)(?:\\s+|=)${arg.source}`, 'g'), '')
    .replace(/(?:^|\s)(?:--continue|-c)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
