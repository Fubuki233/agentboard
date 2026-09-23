/**
 * Reads the compact Codex TUI status line without depending on screen position.
 * Example: `gpt-5.6-sol xhigh fast · 68% left · /workspace`.
 */

import { stripAnsi } from './terminal/tmuxText'

export interface CodexTuiMetadata {
  model: string
  reasoningEffort: string
  serviceTier: 'priority' | 'default'
}

const STATUS_LINE = /^(?<model>(?:gpt|o[1-9]|codex)[^\s·]*)\s+(?<effort>minimal|low|medium|high|xhigh|max|ultra)(?:\s+(?<speed>fast))?(?:\s*·|\s*$)/i

export function parseCodexTuiMetadata(
  content: string | null | undefined
): CodexTuiMetadata | null {
  if (!content) return null
  const lines = stripAnsi(content).split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index]?.trim().match(STATUS_LINE)
    const groups = match?.groups
    if (!groups?.model || !groups.effort) continue
    return {
      model: groups.model,
      reasoningEffort: groups.effort.toLowerCase(),
      serviceTier: groups.speed?.toLowerCase() === 'fast'
        ? 'priority'
        : 'default',
    }
  }
  return null
}
