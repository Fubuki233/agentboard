// turnCompletionTracker.ts - Follows agent turns from appended JSONL log lines.
//
// Pane-based status flips to "waiting" whenever the screen stops changing
// (typing, scrolling, resizes, quiet tool runs), which is far too noisy for
// notifications or status. The agents' own logs mark turns precisely:
//   Claude: a typed prompt or assistant output opens a turn; an assistant
//           message with stop_reason "end_turn", system/turn_duration, an
//           interrupt notice or an API error ends it
//   Codex:  event_msg task_started opens; task_complete or turn_aborted ends
// A turn is reported once, on its first end marker.
import fs from 'node:fs'

/** Largest appended chunk read per poll; older bytes in a burst are skipped. */
const MAX_READ_BYTES = 4 * 1024 * 1024
/** How much of an unseen log is scanned for its latest turn marker. */
const TAIL_SCAN_BYTES = 512 * 1024

// Claude logs these as user lines, but none of them starts a turn: slash
// commands, `!` shell input and their output.
const NON_PROMPT_USER_TEXT = /^\s*<(?:command-name|command-message|local-command-stdout|local-command-stderr|bash-input|bash-stdout|bash-stderr)>/
const INTERRUPT_TEXT = /^\s*\[Request interrupted by user/

type LineKind = 'open' | 'end' | null

interface LogState {
  offset: number
  turnOpen: boolean
  /** Whether turnOpen comes from a marker rather than the priming guess */
  known: boolean
  /** Log mtime in ms, i.e. when the agent last wrote to it */
  writtenAt: number
}

export interface TurnSnapshot {
  open: boolean
  writtenAt: number
}

function userText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const first = content[0] as { type?: unknown; text?: unknown } | undefined
  if (first?.type === 'tool_result') return null
  return content
    .map((part) => (typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : ''))
    .join('')
}

export function classifyLogLine(line: string): LineKind {
  if (!line.includes('"type"')) return null
  let entry: Record<string, unknown>
  try {
    entry = JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
  if (!entry || typeof entry !== 'object') return null

  // Claude Code transcript lines; subagent (sidechain) lines are not the main turn
  if (entry.isSidechain === true) return null
  if (entry.type === 'user') {
    if (entry.isMeta === true || entry.isCompactSummary === true) return null
    const text = userText((entry.message as { content?: unknown } | undefined)?.content)
    if (text === null || NON_PROMPT_USER_TEXT.test(text)) return null
    return INTERRUPT_TEXT.test(text) ? 'end' : 'open'
  }
  if (entry.type === 'system' && entry.subtype === 'turn_duration') return 'end'
  if (entry.type === 'assistant') {
    if (entry.isApiErrorMessage === true) return 'end'
    const message = entry.message as { stop_reason?: unknown } | undefined
    return message?.stop_reason === 'end_turn' ? 'end' : 'open'
  }

  // Codex rollout lines
  if (entry.type === 'event_msg') {
    const payloadType = (entry.payload as { type?: unknown } | undefined)?.type
    if (payloadType === 'task_started') return 'open'
    if (payloadType === 'task_complete' || payloadType === 'turn_aborted') return 'end'
  }
  return null
}

export class TurnCompletionTracker {
  private readonly logs = new Map<string, LogState>()

  /**
   * Read lines appended to `logPath` since the last call and return how many
   * turns finished. The first call for a path only records its current end.
   */
  poll(logPath: string): number {
    let size: number
    let writtenAt: number
    try {
      const stats = fs.statSync(logPath)
      size = stats.size
      writtenAt = stats.mtimeMs
    } catch {
      return 0
    }

    const state = this.logs.get(logPath)
    if (!state || size < state.offset) {
      // Unknown or truncated log: start from its current end, taking the turn
      // state from its latest marker. Without one the turn counts as open, so
      // a run already in progress is still reported when it ends.
      const latest = latestMarker(logPath, size)
      this.logs.set(logPath, {
        offset: size,
        turnOpen: latest !== 'end',
        known: latest !== null,
        writtenAt,
      })
      return 0
    }
    state.writtenAt = writtenAt
    if (size === state.offset) return 0

    const start = Math.max(state.offset, size - MAX_READ_BYTES)
    const chunk = readRange(logPath, start, size)
    if (chunk === null) return 0
    // Only consume complete lines; a partially written line is re-read next poll.
    const lastNewline = chunk.lastIndexOf(0x0a)
    if (lastNewline < 0) {
      state.offset = start
      return 0
    }
    state.offset = start + lastNewline + 1

    let completed = 0
    for (const line of chunk.subarray(0, lastNewline).toString('utf8').split('\n')) {
      const kind = classifyLogLine(line)
      if (kind) state.known = true
      if (kind === 'open') {
        state.turnOpen = true
      } else if (kind === 'end' && state.turnOpen) {
        state.turnOpen = false
        completed += 1
      }
    }
    return completed
  }

  /** Turn state of a polled log, or null until a marker has been seen. */
  turn(logPath: string): TurnSnapshot | null {
    const state = this.logs.get(logPath)
    return state?.known ? { open: state.turnOpen, writtenAt: state.writtenAt } : null
  }

  /** Current size of a tracked log, or null when it has not been polled. */
  offset(logPath: string): number | null {
    return this.logs.get(logPath)?.offset ?? null
  }

  /** Drop state for logs no longer attached to a live session. */
  retain(logPaths: Set<string>): void {
    for (const logPath of this.logs.keys()) {
      if (!logPaths.has(logPath)) this.logs.delete(logPath)
    }
  }
}

function latestMarker(logPath: string, size: number): LineKind {
  const start = Math.max(0, size - TAIL_SCAN_BYTES)
  const chunk = readRange(logPath, start, size)
  if (!chunk) return null
  const lines = chunk.toString('utf8').split('\n')
  // A scan starting mid-file begins inside a line
  if (start > 0) lines.shift()
  for (let index = lines.length - 1; index >= 0; index--) {
    const kind = classifyLogLine(lines[index] ?? '')
    if (kind) return kind
  }
  return null
}

function readRange(logPath: string, start: number, end: number): Buffer | null {
  let fd: number | null = null
  try {
    fd = fs.openSync(logPath, 'r')
    const buffer = Buffer.alloc(end - start)
    const read = fs.readSync(fd, buffer, 0, buffer.length, start)
    return buffer.subarray(0, read)
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}
