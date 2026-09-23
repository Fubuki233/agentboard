// turnCompletionTracker.ts - Detects finished agent turns from appended JSONL log lines.
//
// Pane-based status flips to "waiting" whenever the screen stops changing
// (typing, scrolling, resizes, quiet tool runs), which is far too noisy for
// notifications. The agents' own logs mark the end of a turn precisely:
//   Claude: assistant message with stop_reason "end_turn", or system/turn_duration
//   Codex:  event_msg task_complete (opened by task_started)
// A turn is reported once, on its first end marker; a later user/task-start
// line opens the next turn.
import fs from 'node:fs'

/** Largest appended chunk read per poll; older bytes in a burst are skipped. */
const MAX_READ_BYTES = 4 * 1024 * 1024

type LineKind = 'open' | 'end' | null

interface LogState {
  offset: number
  turnOpen: boolean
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

  // Claude Code transcript lines
  if (entry.type === 'user' && entry.isMeta !== true) return 'open'
  if (entry.type === 'system' && entry.subtype === 'turn_duration') return 'end'
  if (entry.type === 'assistant') {
    const message = entry.message as { stop_reason?: unknown } | undefined
    return message?.stop_reason === 'end_turn' ? 'end' : null
  }

  // Codex rollout lines
  if (entry.type === 'event_msg') {
    const payloadType = (entry.payload as { type?: unknown } | undefined)?.type
    if (payloadType === 'task_started') return 'open'
    if (payloadType === 'task_complete') return 'end'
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
    try {
      size = fs.statSync(logPath).size
    } catch {
      return 0
    }

    const state = this.logs.get(logPath)
    if (!state || size < state.offset) {
      // Unknown or truncated log: start from its current end. The turn counts
      // as open so a run already in progress is still reported when it ends.
      this.logs.set(logPath, { offset: size, turnOpen: true })
      return 0
    }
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
      if (kind === 'open') {
        state.turnOpen = true
      } else if (kind === 'end' && state.turnOpen) {
        state.turnOpen = false
        completed += 1
      }
    }
    return completed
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
