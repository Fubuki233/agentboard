// claudeSessionTitles.ts - Read Claude Code's own session titles from its JSONL log.
//
// Claude Code appends `agent-name` (set with /rename) and `ai-title` (generated)
// entries to the session log and re-appends them every few turns, so the file
// tail is enough. Results are cached per log path by size and mtime.
import fs from 'node:fs'

export interface ClaudeSessionTitle {
  agentName: string | null
  aiTitle: string | null
}

interface CacheEntry {
  size: number
  mtimeMs: number
  value: ClaudeSessionTitle
}

export interface ClaudeSessionTitleStoreOptions {
  initialTailBytes?: number
  maxTailBytes?: number
  maxEntries?: number
}

const MAX_TITLE_LENGTH = 250
const AGENT_NAME_MARKER = '"type":"agent-name"'
const AI_TITLE_MARKER = '"type":"ai-title"'

function normalizeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized ? normalized.slice(0, MAX_TITLE_LENGTH) : null
}

function parseTitleLine(line: string, key: 'agentName' | 'aiTitle'): string | null {
  try {
    const entry = JSON.parse(line) as Record<string, unknown>
    return normalizeTitle(entry[key])
  } catch {
    return null
  }
}

export class ClaudeSessionTitleStore {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly initialTailBytes: number
  private readonly maxTailBytes: number
  private readonly maxEntries: number

  constructor(options: ClaudeSessionTitleStoreOptions = {}) {
    this.initialTailBytes = options.initialTailBytes ?? 256 * 1024
    this.maxTailBytes = options.maxTailBytes ?? 4 * 1024 * 1024
    this.maxEntries = options.maxEntries ?? 2000
  }

  get(logPath: string): ClaudeSessionTitle | null {
    let stat: fs.Stats
    try {
      stat = fs.statSync(logPath)
    } catch {
      this.cache.delete(logPath)
      return null
    }

    const cached = this.cache.get(logPath)
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      return cached.value
    }

    let value: ClaudeSessionTitle
    try {
      value = this.readTail(logPath, stat.size)
    } catch {
      return null
    }
    this.cache.delete(logPath)
    this.cache.set(logPath, { size: stat.size, mtimeMs: stat.mtimeMs, value })
    if (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) this.cache.delete(oldest)
    }
    return value
  }

  private readTail(logPath: string, size: number): ClaudeSessionTitle {
    const fd = fs.openSync(logPath, 'r')
    try {
      let window = Math.min(this.initialTailBytes, size)
      for (;;) {
        const start = size - window
        const buffer = Buffer.alloc(window)
        fs.readSync(fd, buffer, 0, window, start)
        const value = this.scan(buffer.toString('utf8'), start > 0)
        // Claude writes agent-name right after each ai-title, so finding
        // either one means the newest pair is inside this window.
        const found = value.agentName !== null || value.aiTitle !== null
        if (found || window >= Math.min(this.maxTailBytes, size)) return value
        window = Math.min(window * 2, this.maxTailBytes, size)
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  private scan(text: string, startsMidFile: boolean): ClaudeSessionTitle {
    const lines = text.split('\n')
    // The first line of a tail window is usually cut off mid-entry.
    if (startsMidFile) lines.shift()
    let agentName: string | null = null
    let aiTitle: string | null = null
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (agentName === null && line.includes(AGENT_NAME_MARKER)) {
        agentName = parseTitleLine(line, 'agentName')
      } else if (aiTitle === null && line.includes(AI_TITLE_MARKER)) {
        aiTitle = parseTitleLine(line, 'aiTitle')
      }
      if (agentName !== null && aiTitle !== null) break
    }
    return { agentName, aiTitle }
  }
}
