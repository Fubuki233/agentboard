import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

type AgentType = 'claude' | 'claude-rp' | 'codex' | 'pi'

interface SessionRow {
  session_id: string
  log_file_path: string
  project_path: string | null
  agent_type: AgentType
  display_name: string | null
  created_at: string
  last_activity_at: string
  last_user_message: string | null
  current_window: string | null
  is_pinned: number
  last_resume_error: string | null
  launch_command: string | null
}

interface HelperResult {
  ok: boolean
  error?: string
  available?: boolean
  records?: ReturnType<typeof serializeRecord>[]
  tmuxWindow?: string
}

const MAX_TITLE_LENGTH = 250
const MAX_MESSAGE_LENGTH = 250
const DEFAULT_TIMEOUT_MS = 15_000
const INTERACTIVE_SHELL_COMMAND = 'exec "${SHELL:-/bin/sh}" -i'
const SESSION_SHELL_GUARD_PREFIX = "trap ':' INT; "
const SESSION_SHELL_FALLBACK_SUFFIX = `; trap - INT; ${INTERACTIVE_SHELL_COMMAND}`

function main(): void {
  const [action = 'list', databasePath = defaultDatabasePath(), ...args] = process.argv.slice(2)
  if (!fs.existsSync(databasePath)) {
    output(action === 'list'
      ? { ok: true, available: false, records: [] }
      : { ok: false, error: `Agentboard database does not exist: ${databasePath}` })
    return
  }

  const database = new Database(databasePath, action === 'list'
    ? { readonly: true, create: false }
    : { readwrite: true, create: false })
  try {
    database.exec('PRAGMA busy_timeout = 3000')
    switch (action) {
      case 'list':
        output(listRecords(database, Number(args[0]) || 168))
        return
      case 'hibernate':
        output(hibernate(database, args[0], args[1], args[2]))
        return
      case 'close':
        output(closeSession(database, args[0], args[1]))
        return
      case 'wake':
        output(wake(database, args[0], args[1] || 'agentboard'))
        return
      case 'move-history':
        output(moveToHistory(database, args[0]))
        return
      default:
        output({ ok: false, error: `Unknown helper action: ${action}` })
    }
  } catch (error) {
    output({ ok: false, error: safeErrorMessage(error) })
  } finally {
    database.close()
  }
}

function listRecords(database: Database, maxAgeHours: number): HelperResult {
  const cutoff = new Date(Date.now() - Math.max(1, maxAgeHours) * 60 * 60 * 1000).toISOString()
  const records = database.query(`
    SELECT session_id, log_file_path, project_path, agent_type, display_name,
      created_at, last_activity_at, last_user_message, current_window,
      is_pinned, last_resume_error, launch_command
    FROM agent_sessions
    WHERE current_window IS NOT NULL OR is_pinned = 1 OR last_activity_at > ?
    ORDER BY last_activity_at DESC, session_id
  `).all(cutoff) as SessionRow[]
  const titles = readCodexTitles(
    records.filter((record) => record.agent_type === 'codex').map((record) => record.session_id),
  )
  return {
    ok: true,
    available: true,
    records: records.map((record) => serializeRecord(record, titles.get(record.session_id))),
  }
}

function hibernate(
  database: Database,
  sessionId: string | undefined,
  expectedWindow: string | undefined,
  launchCommand: string | undefined,
): HelperResult {
  const record = findRecord(database, sessionId, expectedWindow)
  if (!record) return { ok: false, error: 'The active session is not tracked in Agentboard history yet.' }
  if (expectedWindow && record.current_window !== expectedWindow) {
    if (record.current_window) {
      return { ok: false, error: 'The session window changed; refresh and try again.' }
    }
  }
  const tmuxWindow = record.current_window || expectedWindow
  if (!tmuxWindow) return { ok: true }

  const previousPinned = record.is_pinned
  const previousLaunchCommand = record.launch_command
  const prepared = database.query(`
    UPDATE agent_sessions
    SET is_pinned = 1,
      last_resume_error = NULL,
      launch_command = COALESCE(launch_command, ?)
    WHERE session_id = ? AND current_window IS ?
  `).run(launchCommand || null, record.session_id, record.current_window)
  if (prepared.changes !== 1) {
    return { ok: false, error: 'The session window changed; refresh and try again.' }
  }

  const killed = runTmux(['-u', 'kill-window', '-t', tmuxWindow])
  if (!killed.ok && !isMissingTmuxTarget(killed.error)) {
    database.query(`
      UPDATE agent_sessions SET is_pinned = ?, launch_command = ?
      WHERE session_id = ? AND current_window IS ?
    `).run(previousPinned, previousLaunchCommand, record.session_id, record.current_window)
    return killed
  }

  const finalized = database.query(`
    UPDATE agent_sessions
    SET current_window = NULL, is_pinned = 1, last_resume_error = NULL, wake_started_at = NULL
    WHERE session_id = ? AND current_window IS ?
  `).run(record.session_id, record.current_window)
  return finalized.changes === 1
    ? { ok: true }
    : { ok: false, error: 'The session changed while it was being hibernated; refresh and try again.' }
}

function closeSession(
  database: Database,
  sessionId: string | undefined,
  expectedWindow: string | undefined,
): HelperResult {
  const record = findRecord(database, sessionId, expectedWindow)
  const tmuxWindow = record?.current_window || expectedWindow
  if (!tmuxWindow) return { ok: false, error: 'The active tmux window was not found.' }
  if (record?.current_window && expectedWindow && record.current_window !== expectedWindow) {
    return { ok: false, error: 'The session window changed; refresh and try again.' }
  }

  const previousPinned = record?.is_pinned
  if (record) {
    database.query('UPDATE agent_sessions SET is_pinned = 0 WHERE session_id = ?')
      .run(record.session_id)
  }
  const killed = runTmux(['-u', 'kill-window', '-t', tmuxWindow])
  if (!killed.ok && !isMissingTmuxTarget(killed.error)) {
    if (record && previousPinned !== undefined) {
      database.query('UPDATE agent_sessions SET is_pinned = ? WHERE session_id = ?')
        .run(previousPinned, record.session_id)
    }
    return killed
  }
  if (record) {
    database.query(`
      UPDATE agent_sessions
      SET current_window = NULL, is_pinned = 0, wake_started_at = NULL
      WHERE session_id = ?
    `).run(record.session_id)
  }
  return { ok: true }
}

function wake(
  database: Database,
  sessionId: string | undefined,
  tmuxSession: string,
): HelperResult {
  if (!sessionId) return { ok: false, error: 'Session ID is required.' }
  const record = findRecord(database, sessionId)
  if (!record) return { ok: false, error: 'Session history record was not found.' }
  if (record.current_window) return { ok: true, tmuxWindow: record.current_window }

  const command = keepShellAfterSessionCommand(buildResumeCommand(record))
  const projectPath = record.project_path || os.homedir()
  const name = record.display_name?.trim() || path.basename(projectPath) || record.session_id.slice(0, 8)
  const existingSession = runTmux(['-u', 'has-session', '-t', tmuxSession])
  let created: HelperResult
  if (existingSession.ok) {
    created = runTmux([
      '-u', 'new-window', '-d', '-P', '-F', '#{window_id}',
      '-t', `${tmuxSession}:`, '-n', name, '-c', projectPath, command,
    ])
  } else if (isMissingTmuxSession(existingSession.error)) {
    created = runTmux([
      '-u', 'new-session', '-d', '-P', '-F', '#{window_id}',
      '-s', tmuxSession, '-n', name, '-c', projectPath, command,
    ])
  } else {
    created = existingSession
  }
  if (!created.ok) return created
  const windowId = created.tmuxWindow?.trim()
  if (!windowId) return { ok: false, error: 'tmux did not return the new window ID.' }
  const tmuxWindow = `${tmuxSession}:${windowId}`
  const claim = database.query(`
    UPDATE agent_sessions
    SET current_window = ?, is_pinned = 1, last_resume_error = NULL, wake_started_at = NULL
    WHERE session_id = ? AND current_window IS NULL
  `).run(tmuxWindow, record.session_id)
  if (claim.changes !== 1) {
    runTmux(['-u', 'kill-window', '-t', tmuxWindow])
    return { ok: false, error: 'The session was activated concurrently; refresh and try again.' }
  }
  return { ok: true, tmuxWindow }
}

function moveToHistory(database: Database, sessionId: string | undefined): HelperResult {
  if (!sessionId) return { ok: false, error: 'Session ID is required.' }
  const result = database.query(`
    UPDATE agent_sessions SET is_pinned = 0 WHERE session_id = ? AND current_window IS NULL
  `).run(sessionId)
  return result.changes === 1
    ? { ok: true }
    : { ok: false, error: 'Only a sleeping session can be moved to History.' }
}

function findRecord(
  database: Database,
  sessionId?: string,
  currentWindow?: string,
): SessionRow | null {
  if (sessionId) {
    const record = database.query(`
      SELECT session_id, log_file_path, project_path, agent_type, display_name,
        created_at, last_activity_at, last_user_message, current_window,
        is_pinned, last_resume_error, launch_command
      FROM agent_sessions WHERE session_id = ? LIMIT 1
    `).get(sessionId) as SessionRow | null
    if (record) return record
  }
  if (!currentWindow) return null
  return database.query(`
    SELECT session_id, log_file_path, project_path, agent_type, display_name,
      created_at, last_activity_at, last_user_message, current_window,
      is_pinned, last_resume_error, launch_command
    FROM agent_sessions WHERE current_window = ? LIMIT 1
  `).get(currentWindow) as SessionRow | null
}

function serializeRecord(row: SessionRow, codexTitle?: { name: string | null; title: string | null }) {
  return {
    sessionId: row.session_id,
    logFilePath: row.log_file_path,
    projectPath: row.project_path || '',
    agentType: row.agent_type,
    displayName: resolveDisplayName(row, codexTitle),
    fallbackName: row.display_name?.trim() || '',
    createdAt: row.created_at,
    lastActivityAt: row.last_activity_at,
    lastUserMessage: row.last_user_message?.slice(0, MAX_MESSAGE_LENGTH) || undefined,
    currentWindow: row.current_window,
    isPinned: row.is_pinned === 1,
    lastResumeError: row.last_resume_error || undefined,
    launchCommand: row.launch_command || undefined,
  }
}

function resolveDisplayName(
  row: SessionRow,
  codexTitle?: { name: string | null; title: string | null },
): string {
  const fallback = row.display_name?.trim() || ''
  if (row.agent_type !== 'codex' || !isAutomaticDisplayName(row, fallback)) return fallback
  return normalizeTitle(codexTitle?.name) || normalizeTitle(codexTitle?.title) || fallback
}

function isAutomaticDisplayName(row: SessionRow, displayName: string): boolean {
  const projectLeaf = row.project_path ? path.basename(row.project_path) : ''
  return (
    !displayName ||
    /^\d+$/.test(displayName) ||
    /^codex-\d{8}-\d{6}-\d+$/.test(displayName) ||
    displayName === row.session_id.slice(0, 8) ||
    Boolean(projectLeaf && displayName === projectLeaf) ||
    /^[a-z]+-[a-z]+(?:-[a-z0-9]{1,8})?$/.test(displayName)
  )
}

function normalizeTitle(value: string | null | undefined): string | null {
  const result = value?.replace(/\s+/g, ' ').trim()
  return result ? result.slice(0, MAX_TITLE_LENGTH) : null
}

function readCodexTitles(ids: string[]): Map<string, { name: string | null; title: string | null }> {
  const result = new Map<string, { name: string | null; title: string | null }>()
  const databasePath = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'state_5.sqlite')
  if (ids.length === 0 || !fs.existsSync(databasePath)) return result
  try {
    const database = new Database(databasePath, { readonly: true, create: false })
    try {
      const query = database.query('SELECT name, title FROM threads WHERE id = ? LIMIT 1')
      for (const id of ids) {
        const row = query.get(id) as { name: string | null; title: string | null } | null
        if (row) result.set(id, row)
      }
    } finally {
      database.close()
    }
  } catch {
    // Codex may replace its state database during a refresh. Titles are optional.
  }
  return result
}

function buildResumeCommand(record: SessionRow): string {
  const sessionId = shellQuote(record.session_id)
  const logFilePath = shellQuote(record.log_file_path)
  const base = record.agent_type === 'claude' || record.agent_type === 'claude-rp'
    ? `claude --resume ${sessionId}`
    : record.agent_type === 'pi'
      ? `pi --session ${logFilePath}`
      : `codex resume ${sessionId}`
  return record.launch_command ? injectResumeFlags(base, record.launch_command) : base
}

function keepShellAfterSessionCommand(command: string): string {
  const trimmed = command.trim()
  if (
    trimmed === INTERACTIVE_SHELL_COMMAND ||
    (
      trimmed.startsWith(SESSION_SHELL_GUARD_PREFIX) &&
      trimmed.endsWith(SESSION_SHELL_FALLBACK_SUFFIX)
    )
  ) {
    return trimmed
  }
  return `${SESSION_SHELL_GUARD_PREFIX}${trimmed}${SESSION_SHELL_FALLBACK_SUFFIX}`
}

function injectResumeFlags(base: string, launchCommand: string): string {
  const resumableArg = /(?:"[^"]*"|'[^']*'|\S+)/
  const flags = launchCommand
    .trim()
    .replace(/^\S+\s*/, '')
    .replace(new RegExp(`--resume(?:\\s+|=)${resumableArg.source}`, 'g'), '')
    .replace(new RegExp(`\\bresume\\s+${resumableArg.source}`, 'g'), '')
    .replace(new RegExp(`--session(?:\\s+|=)${resumableArg.source}`, 'g'), '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flags) return base
  const firstSpace = base.indexOf(' ')
  return firstSpace === -1
    ? `${base} ${flags}`
    : `${base.slice(0, firstSpace)} ${flags} ${base.slice(firstSpace + 1)}`
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function runTmux(args: string[]): HelperResult {
  const result = Bun.spawnSync(['tmux', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: DEFAULT_TIMEOUT_MS,
  })
  if (result.signalCode === 'SIGTERM' || result.exitCode === null) {
    return { ok: false, error: 'tmux command timed out.' }
  }
  if (result.exitCode !== 0) {
    return { ok: false, error: result.stderr.toString().trim() || 'tmux command failed.' }
  }
  return { ok: true, tmuxWindow: result.stdout.toString().trim() || undefined }
}

function isMissingTmuxSession(message: string | undefined): boolean {
  const value = message?.toLowerCase() || ''
  return (
    value.includes("can't find session") ||
    value.includes('no server running') ||
    (value.includes('error connecting to') && value.includes('no such file or directory'))
  )
}

function isMissingTmuxTarget(message: string | undefined): boolean {
  const value = message?.toLowerCase() || ''
  return (
    isMissingTmuxSession(message) ||
    value.includes("can't find window") ||
    value.includes('failed to connect to server')
  )
}

function defaultDatabasePath(): string {
  return process.env.AGENTBOARD_DB_PATH || path.join(os.homedir(), '.agentboard', 'agentboard.db')
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Agentboard session operation failed.'
}

function output(result: HelperResult): void {
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

main()
