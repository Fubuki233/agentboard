/**
 * sessionModel.ts — Derives the model selected in an agent launch command.
 */

import type { AgentType } from '@shared/types'

const MODEL_FLAG = /(?:^|\s)(?:--model(?:=|\s+)|-m\s+)(?:["']([^"']+)["']|([^\s"']+))/i

export function getAgentLabel(agentType: AgentType | undefined): string {
  switch (agentType) {
    case 'claude':
      return 'Claude'
    case 'claude-rp':
      return 'Claude RP'
    case 'codex':
      return 'Codex'
    case 'pi':
      return 'Pi'
    default:
      return 'Agent'
  }
}

export function getCommandModel(command: string | undefined): string | null {
  const match = command?.match(MODEL_FLAG)
  const model = (match?.[1] ?? match?.[2] ?? '').trim()
  return model || null
}
