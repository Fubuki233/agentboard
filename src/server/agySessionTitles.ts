/**
 * agySessionTitles.ts - Resolves stable conversation IDs and titles for live
 * Antigravity CLI (`agy`) tmux windows by inspecting open conversation handles
 * under `/proc/<pid>/fd` and reading `conversation_summaries.db` read-only.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'

export interface AgySessionSummary {
  conversationId: string
  title: string
  preview: string
}

const PRESENCE_LOCK_RE = /\/presence\/([0-9a-f-]{36})\.lock$/i
const CONVERSATION_DB_RE = /\/conversations\/([0-9a-f-]{36})\.db(?:-(?:wal|shm))?$/i

export function extractConversationIdsFromFdTargets(targets: string[]): {
  presenceIds: string[]
  conversationIds: string[]
} {
  const presenceSet = new Set<string>()
  const conversationSet = new Set<string>()

  for (const target of targets) {
    const presenceMatch = target.match(PRESENCE_LOCK_RE)
    if (presenceMatch?.[1]) {
      presenceSet.add(presenceMatch[1])
      continue
    }
    const dbMatch = target.match(CONVERSATION_DB_RE)
    if (dbMatch?.[1]) {
      conversationSet.add(dbMatch[1])
    }
  }

  return {
    presenceIds: Array.from(presenceSet),
    conversationIds: Array.from(conversationSet),
  }
}

function readChildPids(pid: number): number[] {
  const result = new Set<number>()
  try {
    const taskDir = `/proc/${pid}/task`
    const tids = fs.readdirSync(taskDir)
    for (const tid of tids) {
      try {
        const raw = fs.readFileSync(path.join(taskDir, tid, 'children'), 'utf8').trim()
        if (!raw) continue
        for (const token of raw.split(/\s+/)) {
          const child = Number.parseInt(token, 10)
          if (Number.isFinite(child) && child > 0) result.add(child)
        }
      } catch {
        // thread may have exited
      }
    }
  } catch {
    // /proc unavailable or process exited
  }
  return Array.from(result)
}

function readFdTargets(pid: number): string[] {
  const fdDir = `/proc/${pid}/fd`
  let entries: string[]
  try {
    entries = fs.readdirSync(fdDir)
  } catch {
    return []
  }
  const targets: string[] = []
  for (const entry of entries) {
    try {
      targets.push(fs.readlinkSync(path.join(fdDir, entry)))
    } catch {
      // fd closed between readdir and readlink
    }
  }
  return targets
}

function collectProcessTreeFdTargets(rootPid: number, maxDepth = 2): string[] {
  const targets: string[] = []
  const visited = new Set<number>()
  const queue: Array<{ pid: number; depth: number }> = [{ pid: rootPid, depth: 0 }]

  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || visited.has(current.pid)) continue
    visited.add(current.pid)
    targets.push(...readFdTargets(current.pid))
    if (current.depth < maxDepth) {
      for (const child of readChildPids(current.pid)) {
        if (!visited.has(child)) {
          queue.push({ pid: child, depth: current.depth + 1 })
        }
      }
    }
  }
  return targets
}

export interface AgySessionTitleStoreOptions {
  agyHomeDir?: string
  resolvePanePid?: (tmuxWindow: string) => number | null
  readProcessFdTargets?: (rootPid: number) => string[]
}

function defaultResolvePanePid(tmuxWindow: string): number | null {
  try {
    const proc = Bun.spawnSync(
      ['tmux', 'list-panes', '-t', tmuxWindow, '-F', '#{pane_pid}'],
      { stdout: 'pipe', stderr: 'ignore' }
    )
    if (proc.exitCode !== 0) return null
    const line = proc.stdout.toString().trim().split(/\r?\n/)[0]?.trim()
    if (!line) return null
    const pid = Number.parseInt(line, 10)
    return Number.isFinite(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

export class AgySessionTitleStore {
  private readonly agyHome: string
  private readonly databasePath: string
  private readonly resolvePanePid: (tmuxWindow: string) => number | null
  private readonly readProcessFdTargets: (rootPid: number) => string[]
  private database: Database | null = null
  private panePidCache = new Map<string, { pid: number | null; expiresAt: number }>()
  private lastKnownByWindow = new Map<string, AgySessionSummary>()

  constructor(options: AgySessionTitleStoreOptions = {}) {
    const agyHome =
      options.agyHomeDir ||
      process.env.AGY_HOME?.trim() ||
      path.join(process.env.HOME || os.homedir(), '.gemini', 'antigravity-cli')
    this.agyHome = agyHome
    this.databasePath = path.join(agyHome, 'conversation_summaries.db')
    this.resolvePanePid = options.resolvePanePid ?? defaultResolvePanePid
    this.readProcessFdTargets = options.readProcessFdTargets ?? collectProcessTreeFdTargets
  }

  getConversationDbPath(conversationId: string): string {
    return path.join(this.agyHome, 'conversations', `${conversationId}.db`)
  }

  getForWindow(tmuxWindow: string, nowMs = Date.now()): AgySessionSummary | null {
    if (!tmuxWindow.trim()) return null

    const pid = this.getPanePid(tmuxWindow, nowMs)
    if (!pid) return this.lastKnownByWindow.get(tmuxWindow) ?? null

    const targets = this.readProcessFdTargets(pid)
    const { presenceIds, conversationIds } = extractConversationIdsFromFdTargets(targets)
    const candidateIds = [...presenceIds, ...conversationIds.filter((id) => !presenceIds.includes(id))]
    if (candidateIds.length === 0) {
      return this.lastKnownByWindow.get(tmuxWindow) ?? null
    }

    const summary = this.queryBestRootSummary(candidateIds, new Set(presenceIds))
    if (summary) {
      this.lastKnownByWindow.set(tmuxWindow, summary)
      return summary
    }
    return this.lastKnownByWindow.get(tmuxWindow) ?? null
  }

  pruneWindows(activeWindows: ReadonlySet<string>): void {
    for (const key of this.lastKnownByWindow.keys()) {
      if (!activeWindows.has(key)) this.lastKnownByWindow.delete(key)
    }
    for (const key of this.panePidCache.keys()) {
      if (!activeWindows.has(key)) this.panePidCache.delete(key)
    }
  }

  close(): void {
    this.database?.close()
    this.database = null
  }

  private getPanePid(tmuxWindow: string, nowMs: number): number | null {
    const cached = this.panePidCache.get(tmuxWindow)
    if (cached && cached.expiresAt > nowMs) {
      return cached.pid
    }
    const pid = this.resolvePanePid(tmuxWindow)
    this.panePidCache.set(tmuxWindow, { pid, expiresAt: nowMs + 10_000 })
    return pid
  }

  private queryBestRootSummary(
    candidateIds: string[],
    presenceSet: ReadonlySet<string>
  ): AgySessionSummary | null {
    try {
      const db = this.getDatabase()
      if (!db) return null
      const placeholders = candidateIds.map(() => '?').join(', ')
      const rows = db
        .query(
          `SELECT conversation_id, title, preview, parent_conversation_id, last_modified_time
           FROM conversation_summaries
           WHERE conversation_id IN (${placeholders})
             AND parent_conversation_id = ''`
        )
        .all(...candidateIds) as Array<{
        conversation_id: string
        title: string
        preview: string
        last_modified_time: string
      }>

      if (rows.length === 0) return null

      // Prefer a conversation whose presence lock is held; otherwise newest modified.
      rows.sort((a, b) => {
        const aPresence = presenceSet.has(a.conversation_id) ? 1 : 0
        const bPresence = presenceSet.has(b.conversation_id) ? 1 : 0
        if (aPresence !== bPresence) return bPresence - aPresence
        return (b.last_modified_time || '').localeCompare(a.last_modified_time || '')
      })

      const best = rows[0]!
      const title = (best.title || '').trim()
      const preview = (best.preview || '').trim()
      if (!title && !preview) return null
      return {
        conversationId: best.conversation_id,
        title: title || preview,
        preview,
      }
    } catch {
      this.close()
      return null
    }
  }

  private getDatabase(): Database | null {
    if (this.database) return this.database
    if (!fs.existsSync(this.databasePath)) return null
    this.database = new Database(this.databasePath, {
      readonly: true,
      create: false,
    })
    return this.database
  }
}
