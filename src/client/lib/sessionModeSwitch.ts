/**
 * sessionModeSwitch.ts - Pure helpers for converting sessions independently or
 * in bulk between ACP Chat mode and tmux Terminal mode.
 */
import type { AcpChatSummary } from '@shared/acp'
import type { AgentType } from '@shared/types'

export type SessionBackendMode = 'acp' | 'tmux'

function quoteShellArg(value: string): string {
  if (/^[a-zA-Z0-9._\-/:@+=]+$/.test(value)) return value
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * Maps a tmux session's agentType / launch command to the best matching ACP agent ID.
 */
export function mapTmuxAgentToAcpId(agentType?: AgentType, command?: string): string {
  if (agentType === 'claude' || agentType === 'claude-rp') return 'claude'
  if (agentType === 'codex') return 'codex'
  if (agentType === 'agy') return 'agy'
  if (agentType === 'dsh') return 'dsh'

  const firstToken = (command ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (firstToken.includes('claude')) return 'claude'
  if (firstToken.includes('codex')) return 'codex'
  if (firstToken.includes('agy')) return 'agy'
  if (firstToken === 'dsh' || firstToken.endsWith('/dsh')) return 'dsh'
  return 'agy'
}

/**
 * Builds the tmux launch command when switching an ACP chat into a tmux terminal,
 * resuming the underlying CLI session when an acpSessionId is available.
 */
export function buildTmuxCommandForAcpChat(
  chat: Pick<AcpChatSummary, 'agentId' | 'acpSessionId'>
): string {
  const sid = chat.acpSessionId?.trim()
  switch (chat.agentId) {
    case 'agy':
      return sid ? `agy --resume ${quoteShellArg(sid)}` : 'agy'
    case 'claude':
      return sid ? `claude --resume ${quoteShellArg(sid)}` : 'claude'
    case 'codex':
      return sid ? `codex resume ${quoteShellArg(sid)}` : 'codex'
    case 'dsh':
      return 'dsh'
    default:
      return chat.agentId
  }
}
