import path from 'node:path'
import type { AgentSession } from '../shared/types'
import { config } from './config'
import { CodexThreadTitleStore, type CodexThreadTitle } from './codexThreadTitles'
import { ClaudeSessionTitleStore, type ClaudeSessionTitle } from './claudeSessionTitles'
import type { AgentSessionRecord } from './db'
import { isGeneratedSessionName } from './nameGenerator'

const MAX_CODEX_TITLE_LENGTH = 250
const CODEX_NUMBERED_NAME = /^codex-\d{8}-\d{6}-\d+$/
const codexThreadTitles = new CodexThreadTitleStore(config.codexHomeDir)
const claudeSessionTitles = new ClaudeSessionTitleStore()

type CodexTitleResolver = (sessionId: string) => CodexThreadTitle | null
type ClaudeTitleResolver = (logPath: string) => ClaudeSessionTitle | null

function normalizeCodexTitle(value: string | null | undefined): string | null {
  const normalized = value?.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  return normalized.slice(0, MAX_CODEX_TITLE_LENGTH)
}

export function isAutomaticCodexDisplayName(record: AgentSessionRecord): boolean {
  const displayName = record.displayName.trim()
  const projectLeaf = record.projectPath ? path.basename(record.projectPath) : ''
  return (
    !displayName ||
    /^\d+$/.test(displayName) ||
    CODEX_NUMBERED_NAME.test(displayName) ||
    displayName === record.sessionId.slice(0, 8) ||
    Boolean(projectLeaf && displayName === projectLeaf) ||
    isGeneratedSessionName(displayName)
  )
}

/**
 * Sidebar name for an agent log. A name the user chose wins; an automatic
 * name (generated, numeric, project leaf) gives way to the agent's own title:
 * Codex's thread index, or Claude's `/rename` name and then its AI title.
 */
export function resolveAgentSessionDisplayName(
  record: AgentSessionRecord,
  resolveCodexTitle: CodexTitleResolver = (sessionId) =>
    codexThreadTitles.get(sessionId),
  resolveClaudeTitle: ClaudeTitleResolver = (logPath) =>
    claudeSessionTitles.get(logPath)
): string {
  const fallback = record.displayName.trim()
  if (!isAutomaticCodexDisplayName(record)) return fallback

  if (record.agentType === 'claude' || record.agentType === 'claude-rp') {
    const claudeTitle = record.logFilePath ? resolveClaudeTitle(record.logFilePath) : null
    return claudeTitle?.agentName ?? claudeTitle?.aiTitle ?? fallback
  }
  if (record.agentType !== 'codex') return fallback

  const codexTitle = resolveCodexTitle(record.sessionId)
  return (
    normalizeCodexTitle(codexTitle?.name) ??
    normalizeCodexTitle(codexTitle?.title) ??
    fallback
  )
}

export function toAgentSession(record: AgentSessionRecord): AgentSession {
  return {
    sessionId: record.sessionId,
    logFilePath: record.logFilePath,
    projectPath: record.projectPath,
    agentType: record.agentType,
    displayName: resolveAgentSessionDisplayName(record),
    createdAt: record.createdAt,
    lastActivityAt: record.lastActivityAt,
    isActive: record.currentWindow !== null,
    host: config.hostLabel,
    lastUserMessage: record.lastUserMessage
      ? record.lastUserMessage.slice(0, 250)
      : undefined,
    isPinned: record.isPinned,
    lastResumeError: record.lastResumeError ?? undefined,
    slot: record.slot ?? undefined,
  }
}

export function deriveDisplayName(
  projectPath: string,
  sessionId: string,
  fallback?: string
): string {
  if (fallback && fallback.trim()) {
    return fallback.trim()
  }
  if (projectPath) {
    const leaf = path.basename(projectPath)
    if (leaf) return leaf
  }
  return sessionId.slice(0, 8)
}
