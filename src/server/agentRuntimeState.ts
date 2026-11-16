// agentRuntimeState.ts - Background work reported by the agents' own local state.
//
// Claude Code keeps one JSON file per live session whose status becomes "shell"
// when its turn is over but background commands or subagents are still running,
// and "waiting" while a dialog (a permission prompt, a question) waits on the user.
// Codex has no such file, so a subagent counts as running while its own rollout
// has an open turn. Anything unknown here falls back to the pane footer.
import fs from 'node:fs/promises'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import type { Session } from '../shared/types'
import { classifyLogLine } from './turnCompletionTracker'
import { STALE_TURN_MS } from './turnLogStatus'
import { logger } from './logger'

const ROLLOUT_TAIL_BYTES = 256 * 1024
const MAX_CHILD_THREADS = 20

export interface ClaudeSessionRecord {
  sessionId: string
  pid: number
  status: string
  updatedAt: number
}

export function parseClaudeSessionRecord(text: string): ClaudeSessionRecord | null {
  try {
    const value = JSON.parse(text) as Partial<ClaudeSessionRecord>
    if (typeof value.sessionId !== 'string' || typeof value.pid !== 'number') return null
    if (typeof value.status !== 'string') return null
    return {
      sessionId: value.sessionId,
      pid: value.pid,
      status: value.status,
      updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
    }
  } catch {
    return null
  }
}

/** Newest record per session among live processes; crashed ones leave files behind. */
export function latestLiveStatuses(
  records: ClaudeSessionRecord[],
  isAlive: (pid: number) => boolean
): Map<string, string> {
  const newest = new Map<string, ClaudeSessionRecord>()
  for (const record of records) {
    const current = newest.get(record.sessionId)
    if ((!current || record.updatedAt > current.updatedAt) && isAlive(record.pid)) {
      newest.set(record.sessionId, record)
    }
  }
  return new Map(Array.from(newest, ([sessionId, record]) => [sessionId, record.status]))
}

/** Whether the last turn marker in a chunk of a rollout log opens a turn. */
export function hasOpenTurn(logTail: string): boolean {
  const lines = logTail.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const kind = classifyLogLine(lines[index] ?? '')
    if (kind) return kind === 'open'
  }
  return false
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function readLogTail(filePath: string): Promise<{ tail: string; modifiedAt: number } | null> {
  let handle: fs.FileHandle | null = null
  try {
    handle = await fs.open(filePath, 'r')
    const { size, mtimeMs } = await handle.stat()
    const length = Math.min(size, ROLLOUT_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    return { tail: buffer.toString('utf8'), modifiedAt: mtimeMs }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

export interface AgentRuntimeStateOptions {
  claudeConfigDir: string
  codexHomeDir: string
  isAlive?: (pid: number) => boolean
  now?: () => number
}

export class AgentRuntimeState {
  private claudeStatuses = new Map<string, string>()
  private codexParentsWithWork = new Set<string>()
  private refreshing = false

  constructor(private readonly options: AgentRuntimeStateOptions) {}

  async refresh(sessions: Session[]): Promise<void> {
    if (this.refreshing) return
    this.refreshing = true
    try {
      this.claudeStatuses = await this.readClaudeStatuses()
      this.codexParentsWithWork = await this.readCodexParents(sessions)
    } catch (error) {
      logger.warn('agent_runtime_refresh_failed', { error: String(error) })
    } finally {
      this.refreshing = false
    }
  }

  /** True or false when the agent's own data says so; undefined when it cannot tell. */
  backgroundWork(session: Session): boolean | undefined {
    const id = session.agentSessionId?.trim()
    if (session.remote || !id) return undefined
    if (session.agentType === 'codex') return this.codexParentsWithWork.has(id) ? true : undefined
    if (session.agentType === 'claude' || session.agentType === 'claude-rp') {
      const status = this.claudeStatuses.get(id)
      return status === undefined ? undefined : status === 'shell'
    }
    return undefined
  }

  /** True or false when the agent says whether a dialog waits on the user; undefined when it cannot tell. */
  awaitingUser(session: Session): boolean | undefined {
    const id = session.agentSessionId?.trim()
    if (session.remote || !id) return undefined
    if (session.agentType !== 'claude' && session.agentType !== 'claude-rp') return undefined
    const status = this.claudeStatuses.get(id)
    return status === undefined ? undefined : status === 'waiting'
  }

  private async readClaudeStatuses(): Promise<Map<string, string>> {
    const directory = path.join(this.options.claudeConfigDir, 'sessions')
    const names = await fs.readdir(directory).catch(() => [] as string[])
    const records = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) =>
          fs
            .readFile(path.join(directory, name), 'utf8')
            .then(parseClaudeSessionRecord)
            .catch(() => null)
        )
    )
    return latestLiveStatuses(
      records.filter((record): record is ClaudeSessionRecord => record !== null),
      this.options.isAlive ?? processIsAlive
    )
  }

  private async readCodexParents(sessions: Session[]): Promise<Set<string>> {
    const parents = sessions.flatMap((session) => {
      const id = session.agentSessionId?.trim()
      return session.agentType === 'codex' && !session.remote && id ? [id] : []
    })
    const result = new Set<string>()
    if (parents.length === 0) return result
    const childLogs = this.queryChildRollouts(parents)
    const now = (this.options.now ?? Date.now)()
    await Promise.all(
      Array.from(childLogs, async ([parent, rollouts]) => {
        for (const rollout of rollouts) {
          const log = await readLogTail(rollout)
          // Edges never close, and a crashed child leaves its turn open forever.
          if (log && now - log.modifiedAt < STALE_TURN_MS && hasOpenTurn(log.tail)) {
            result.add(parent)
            return
          }
        }
      })
    )
    return result
  }

  private queryChildRollouts(parents: string[]): Map<string, string[]> {
    const result = new Map<string, string[]>()
    let database: Database | null = null
    try {
      database = new Database(path.join(this.options.codexHomeDir, 'state_5.sqlite'), { readonly: true })
      const query = database.query<{ rollout_path: string }, [string, number]>(
        `SELECT t.rollout_path FROM thread_spawn_edges e
         JOIN threads t ON t.id = e.child_thread_id
         WHERE e.parent_thread_id = ? ORDER BY t.updated_at DESC LIMIT ?`
      )
      for (const parent of parents) {
        result.set(parent, query.all(parent, MAX_CHILD_THREADS).map((row) => row.rollout_path))
      }
    } catch {
      // Missing or older Codex state: the pane footer still applies.
    } finally {
      database?.close()
    }
    return result
  }
}
