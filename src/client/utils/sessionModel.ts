/**
 * sessionModel.ts — Derives the model selected in an agent launch command.
 */

import type { AgentType } from '@shared/types'

const MODEL_FLAG = /(?:^|\s)(?:--model(?:=|\s+)|-m\s+)(?:["']([^"']+)["']|([^\s"']+))/i
const REASONING_EFFORT_FLAG = /(?:^|\s)(?:-c|--config)(?:=|\s+)["']?model_reasoning_effort\s*=\s*["']?([a-z0-9_-]+)/i
const DIRECT_REASONING_EFFORT_FLAG = /(?:^|\s)--reasoning-effort(?:=|\s+)["']?([a-z0-9_-]+)/i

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
    case 'agy':
      return 'Agy'
    case 'dsh':
      return 'DSH'
    default:
      return 'Agent'
  }
}

export function getCommandModel(command: string | undefined): string | null {
  const match = command?.match(MODEL_FLAG)
  const model = (match?.[1] ?? match?.[2] ?? '').trim()
  return model || null
}

export function getCommandReasoningEffort(command: string | undefined): string | null {
  const direct = command?.match(DIRECT_REASONING_EFFORT_FLAG)?.[1]
  if (direct?.trim()) return direct.trim()
  const config = command?.match(REASONING_EFFORT_FLAG)?.[1]
  return config?.trim() || null
}
