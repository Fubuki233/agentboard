import path from 'node:path'
import type { AgentSession } from '../shared/types'
import { config } from './config'
import { CodexThreadTitleStore, type CodexThreadTitle } from './codexThreadTitles'
import type { AgentSessionRecord } from './db'
import { isGeneratedSessionName } from './nameGenerator'

const MAX_CODEX_TITLE_LENGTH = 250
const CODEX_NUMBERED_NAME = /^codex-\d{8}-\d{6}-\d+$/
const codexThreadTitles = new CodexThreadTitleStore(config.codexHomeDir)

type CodexTitleResolver = (sessionId: string) => CodexThreadTitle | null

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

export function resolveAgentSessionDisplayName(
  record: AgentSessionRecord,
  resolveCodexTitle: CodexTitleResolver = (sessionId) =>
    codexThreadTitles.get(sessionId)
): string {
  const fallback = record.displayName.trim()
  if (record.agentType !== 'codex' || !isAutomaticCodexDisplayName(record)) {
    return fallback
  }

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
