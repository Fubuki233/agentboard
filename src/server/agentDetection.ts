// agentDetection.ts - Shared agent type detection logic
// Used by both SessionManager and sessionRefreshWorker

import type { AgentType } from '../shared/types'

export const INTERACTIVE_SHELL_COMMAND = 'exec "${SHELL:-/bin/sh}" -i'
const SESSION_SHELL_GUARD_PREFIX = "trap ':' INT; "
const SESSION_SHELL_FALLBACK_SUFFIX = `; trap - INT; ${INTERACTIVE_SHELL_COMMAND}`
// tmux 3.6 reports #{pane_start_command} with `$` escaped, and launch commands
// already stored in SQLite keep that escaped form.
const ESCAPED_SESSION_SHELL_FALLBACK_SUFFIX = SESSION_SHELL_FALLBACK_SUFFIX.replace('$', '\\$')

const LEGACY_TERMINAL_COMMANDS = new Set([
  'bash -l',
  'exec "${SHELL:-/bin/sh}"',
])

export function normalizeSessionCreateCommand(command?: string): string {
  const trimmed = command?.trim() || ''
  if (!trimmed) return 'claude'
  return LEGACY_TERMINAL_COMMANDS.has(trimmed)
    ? INTERACTIVE_SHELL_COMMAND
    : trimmed
}

/**
 * Keep the tmux pane alive when an agent exits (including after Ctrl+C) by
 * replacing the completed launch shell with an interactive shell.
 */
export function keepShellAfterSessionCommand(command?: string): string {
  const normalized = normalizeSessionCreateCommand(command)
  if (
    normalized === INTERACTIVE_SHELL_COMMAND ||
    (
      normalized.startsWith(SESSION_SHELL_GUARD_PREFIX) &&
      normalized.endsWith(SESSION_SHELL_FALLBACK_SUFFIX)
    )
  ) {
    return normalized
  }
  return `${SESSION_SHELL_GUARD_PREFIX}${normalized}${SESSION_SHELL_FALLBACK_SUFFIX}`
}

function unquoteShellString(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if (first === "'" && last === "'") {
      // Undo our shellQuote escaping: 'foo'\''bar' -> foo'bar
      return trimmed.slice(1, -1).replace(/'\\''/g, "'")
    }
    if (first === '"' && last === '"') {
      // Best-effort: undo the escapes bash honors inside double quotes.
      return trimmed.slice(1, -1).replace(/\\([$`"\\])/g, '$1')
    }
  }
  return trimmed
}

function unwrapBashLoginWrapper(command: string): string | null {
  // Expect: bash -lc/-lic <cmd>. Some tmux formatters lose quoting, so treat
  // the "cmd" as the rest of the string after the flags token.
  const trimmed = command.trim()
  const firstSpace = trimmed.search(/\s/)
  if (firstSpace === -1) return null

  const bashToken = trimmed.slice(0, firstSpace)
  const bashBase = bashToken.split('/').pop()
  if (bashBase !== 'bash') return null

  let idx = firstSpace
  while (idx < trimmed.length && /\s/.test(trimmed[idx]!)) idx++

  let sawLogin = false
  let sawCommand = false

  while (idx < trimmed.length) {
    const tokenStart = idx
    while (idx < trimmed.length && !/\s/.test(trimmed[idx]!)) idx++
    const tok = trimmed.slice(tokenStart, idx)
    while (idx < trimmed.length && /\s/.test(trimmed[idx]!)) idx++

    if (!tok.startsWith('-') || tok === '-') {
      return null
    }
    if (tok === '--') {
      break
    }
    if (tok.startsWith('--')) {
      // Ignore long options; we only care about short option bundles like -lc/-lic.
      continue
    }
    if (!/^-[a-zA-Z]+$/.test(tok)) {
      continue
    }

    const letters = tok.slice(1)
    if (letters.includes('l')) sawLogin = true
    if (letters.includes('c')) {
      sawCommand = true
      break
    }
  }

  if (!sawLogin || !sawCommand) return null

  const rest = trimmed.slice(idx).trim()
  if (!rest) return null
  return unquoteShellString(rest)
}

export function normalizePaneStartCommand(command: string): string {
  const trimmed = command.trim()
  if (!trimmed) return ''
  // tmux #{pane_start_command} may wrap the entire command in quotes
  const unquoted = unquoteShellString(trimmed)
  const unwrapped = unwrapBashLoginWrapper(unquoted)
  const normalized = unwrapped ?? unquoted
  if (!normalized.startsWith(SESSION_SHELL_GUARD_PREFIX)) return normalized
  const suffix = [SESSION_SHELL_FALLBACK_SUFFIX, ESCAPED_SESSION_SHELL_FALLBACK_SUFFIX]
    .find((candidate) => normalized.endsWith(candidate))
  return suffix
    ? normalized.slice(SESSION_SHELL_GUARD_PREFIX.length, -suffix.length).trim()
    : normalized
}

/**
 * Infer agent type from the pane start command.
 * Handles various invocation patterns:
 * - Full paths: /usr/local/bin/claude -> claude
 * - Package runners: npx codex, bunx claude -> codex, claude
 * - Flags: claude --help, codex --search -> claude, codex
 * - Quoted commands: "codex --search" -> codex
 */
export function inferAgentType(command: string): AgentType | undefined {
  const normalizedInput = normalizePaneStartCommand(command)
  if (!normalizedInput) {
    return undefined
  }

  const normalized = normalizedInput.toLowerCase().trim().replace(/^["']|["']$/g, '')
  const parts = normalized.split(/\s+/)

  for (const part of parts) {
    // Skip common package runners/prefixes
    if (['npx', 'bunx', 'pnpm', 'yarn', 'env'].includes(part)) {
      continue
    }
    // Skip environment variable assignments (KEY=value)
    if (part.includes('=')) {
      continue
    }
    // Skip flags
    if (part.startsWith('-')) {
      continue
    }

    // Extract base name from path
    const baseName = part.split('/').pop() || part

    if (baseName === 'claude') {
      return 'claude'
    }
    if (baseName === 'codex') {
      return 'codex'
    }
    if (baseName === 'pi') {
      return 'pi'
    }
    if (baseName === 'agy') {
      return 'agy'
    }
    if (baseName === 'dsh') {
      return 'dsh'
    }

    // Found a non-skippable command that isn't a known agent
    break
  }

  return undefined
}
