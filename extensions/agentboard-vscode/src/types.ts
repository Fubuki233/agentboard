import type { AgentSession, AgentType, Session, SessionStatus } from '../../../src/shared/types'

export type { AgentSession, AgentType, Session, SessionStatus }

export interface LocalSessionSettings {
  tmuxSession: string
  databasePath: string
  commandTimeoutMs: number
  workingGracePeriodMs: number
  historyMaxAgeHours: number
}

export interface SessionSnapshot {
  sessions: Session[]
  sleeping: AgentSession[]
  history: AgentSession[]
  tmuxSession: string
  host: string
  lifecycleAvailable: boolean
  lifecycleError?: string
}

export interface SessionDatabaseRecord {
  sessionId: string
  logFilePath: string
  projectPath: string
  agentType: AgentType
  displayName: string
  fallbackName: string
  createdAt: string
  lastActivityAt: string
  lastUserMessage?: string
  currentWindow: string | null
  isPinned: boolean
  lastResumeError?: string
  launchCommand?: string
}
