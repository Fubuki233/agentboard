/**
 * quickReply.ts - Decide when an agent prompt can be answered from a card.
 * Only yes/no tool approvals qualify; open questions must go to the terminal.
 */
import type { AgentType } from './types'

export type QuickReplyAction = 'allow' | 'deny'

const APPROVAL_PROMPT =
  /do you want to (proceed|continue|allow|run|make|create|overwrite)\b|would you like to (run|make|apply)\b|approve this (command|change|action)|\b1\.\s*yes\b[\s\S]*\b[2-9]\.\s*no\b/i

const CLAUDE_KEYS: Record<QuickReplyAction, string> = { allow: '1', deny: 'Escape' }
const CODEX_KEYS: Record<QuickReplyAction, string> = { allow: 'y', deny: 'Escape' }

/** Checks only the last lines so quoted prompt text further up cannot match. */
export function isApprovalPromptText(text: string | undefined | null): boolean {
  if (!text) return false
  const lines = text.split('\n')
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop()
  return APPROVAL_PROMPT.test(lines.slice(-12).join('\n'))
}

/** tmux send-keys arguments for the agent, or null when it has no known mapping. */
export function quickReplyKey(
  agentType: AgentType | undefined,
  action: QuickReplyAction
): string | null {
  if (agentType === 'claude' || agentType === 'claude-rp') return CLAUDE_KEYS[action]
  if (agentType === 'codex') return CODEX_KEYS[action]
  return null
}
