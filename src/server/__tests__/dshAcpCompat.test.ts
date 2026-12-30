import { Database as SQLiteDatabase } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AcpAgentId } from '../../shared/acp'
import type { AgentType } from '../../shared/types'
import { AcpProcess } from '../acp/process'
import { getRegisteredAcpAgents } from '../acp/registry'
import { AcpChatService } from '../acp/service'
import { ActiveTurn } from '../acp/turns'
import { inferAgentType } from '../agentDetection'
import { initDatabase } from '../db'

const MOCK_DSH_AGENT_SCRIPT = `
import fs from 'node:fs'

const mode = process.argv[2]
const logPath = process.argv[3]
const localUser = osUser()

function osUser() {
  return process.env.USER || 'tester'
}

function logRpc(entry) {
  fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n')
}

function writeLine(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

let seq = 0
let pendingPrompt = null
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('end', () => process.exit(0))

process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx = buffer.indexOf('\\n')
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    idx = buffer.indexOf('\\n')
    if (!line) continue
    const msg = JSON.parse(line)
    logRpc({ method: msg.method, params: msg.params ?? null })

    if (msg.method === 'initialize') {
      const caps =
        mode === 'no-close'
          ? { sessionCapabilities: { resume: {} } }
          : { sessionCapabilities: { resume: {}, close: {} } }
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: caps },
      })
    } else if (msg.method === 'session/resume') {
      if (mode === 'resume-fail') {
        writeLine({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32001, message: 'Session not found' },
        })
      } else {
        writeLine({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'deepseek-chat',
                options: [
                  {
                    group: 'deepseek',
                    name: 'DeepSeek',
                    options: [
                      { value: 'deepseek-chat', name: 'DeepSeek Chat' },
                      { value: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
                    ],
                  },
                ],
              },
              {
                id: 'reasoning_effort',
                name: 'Reasoning Effort',
                category: 'thought_level',
                type: 'select',
                currentValue: '',
                options: [
                  { value: '', name: 'Default' },
                  { value: 'high', name: 'High' },
                ],
              },
            ],
            modes: {
              currentModeId: 'code',
              availableModes: [
                { id: 'code', name: 'Code' },
                { id: 'plan', name: 'Plan' },
              ],
            },
          },
        })
      }
    } else if (msg.method === 'session/new') {
      seq += 1
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId: 'dsh-new-' + seq,
          configOptions: [],
        },
      })
    } else if (msg.method === 'session/prompt') {
      if (mode === 'steer-cancel') {
        const promptBlocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : []
        const promptText = promptBlocks.map((b) => b.text || '').join(' ')
        if (promptText.includes('LONG_RUNNING')) {
          pendingPrompt = { id: msg.id, sessionId: msg.params.sessionId }
          writeLine({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: msg.params.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'partial-before-insert' },
              },
            },
          })
        } else {
          writeLine({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: msg.params.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'replied:' + promptText },
              },
            },
          })
          writeLine({
            jsonrpc: '2.0',
            id: msg.id,
            result: { stopReason: 'end_turn' },
          })
        }
      } else {
        writeLine({
          jsonrpc: '2.0',
          id: msg.id,
          result: { stopReason: 'end_turn' },
        })
      }
    } else if (msg.method === 'session/cancel') {
      if (pendingPrompt) {
        const done = pendingPrompt
        pendingPrompt = null
        writeLine({
          jsonrpc: '2.0',
          id: done.id,
          result: { stopReason: 'cancelled' },
        })
      }
    } else if (msg.method === 'session/close') {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: {} })
    } else if (msg.method === 'session/list') {
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessions: [{ sessionId: 'listed-1', cwd: '/tmp', title: 'Listed session' }],
        },
      })
    } else if (msg.id !== undefined) {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }
})
`

interface RpcLogEntry {
  method: string
  params: Record<string, unknown> | null
}

async function readRpcLog(logPath: string): Promise<RpcLogEntry[]> {
  const raw = await fs.readFile(logPath, 'utf8')
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RpcLogEntry)
}

async function createMockAgentEnv(mode: string) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `ab-dsh-${mode}-`))
  const scriptPath = path.join(tmpDir, 'mock-dsh.mjs')
  const logPath = path.join(tmpDir, 'rpc.jsonl')
  await fs.writeFile(scriptPath, MOCK_DSH_AGENT_SCRIPT, 'utf8')
  await fs.writeFile(logPath, '', 'utf8')
  return {
    tmpDir,
    logPath,
    command: [process.execPath, scriptPath, mode, logPath],
    cleanup: async () => {
      await fs.rm(tmpDir, { recursive: true, force: true })
    },
  }
}

async function waitFor(check: () => Promise<boolean> | boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('ACP registry for dsh', () => {
  test('includes built-in dsh agent with DeepSeek Harness name and --profile acp default command', () => {
    const prev = process.env.AGENTBOARD_ACP_DSH_COMMAND
    delete process.env.AGENTBOARD_ACP_DSH_COMMAND
    try {
      const agents = getRegisteredAcpAgents()
      const dsh = agents.find((a) => a.id === 'dsh')
      expect(dsh).toBeDefined()
      expect(dsh?.name).toBe('DeepSeek Harness')
      expect(dsh?.command.slice(1)).toEqual(['--profile', 'acp'])
      expect(path.basename(dsh?.command[0] ?? '')).toBe('dsh')
    } finally {
      if (prev === undefined) delete process.env.AGENTBOARD_ACP_DSH_COMMAND
      else process.env.AGENTBOARD_ACP_DSH_COMMAND = prev
    }
  })

  test('allows overriding dsh command via AGENTBOARD_ACP_DSH_COMMAND', () => {
    const prev = process.env.AGENTBOARD_ACP_DSH_COMMAND
    process.env.AGENTBOARD_ACP_DSH_COMMAND = '"/opt/custom/dsh" --profile acp --model deepseek-reasoner'
    try {
      const dsh = getRegisteredAcpAgents().find((a) => a.id === 'dsh')
      expect(dsh?.command).toEqual([
        '/opt/custom/dsh',
        '--profile',
        'acp',
        '--model',
        'deepseek-reasoner',
      ])
    } finally {
      if (prev === undefined) delete process.env.AGENTBOARD_ACP_DSH_COMMAND
      else process.env.AGENTBOARD_ACP_DSH_COMMAND = prev
    }
  })
})

describe('ACP session/resume protocol', () => {
  const localUser = os.userInfo().username

  test('calls session/resume with grouped model, empty-string reasoning_effort, and modes, and reuses live session when !canLoad even with captureHistory', async () => {
    const env = await createMockAgentEnv('resume-ok')
    const proc = new AcpProcess(
      { id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 },
      localUser
    )
    try {
      const opened = await proc.openSession(env.tmpDir, 'dsh-sess-1')
      expect(opened.sessionId).toBe('dsh-sess-1')
      expect(opened.contextLost).toBe(false)
      expect(opened.reloaded).toBe(true)
      expect(opened.session.modes).toEqual({
        current: 'code',
        available: [
          { id: 'code', name: 'Code', description: undefined },
          { id: 'plan', name: 'Plan', description: undefined },
        ],
      })
      expect(opened.session.configOptions).toHaveLength(2)
      expect(opened.session.configOptions[0]).toMatchObject({
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: 'deepseek-chat',
      })
      expect(opened.session.configOptions[1]).toMatchObject({
        id: 'reasoning_effort',
        type: 'select',
        currentValue: '',
      })

      const reused = await proc.openSession(env.tmpDir, 'dsh-sess-1', { captureHistory: true })
      expect(reused.sessionId).toBe('dsh-sess-1')
      expect(reused.contextLost).toBe(false)
      expect(reused.reloaded).toBe(false)
      expect(reused.session).toBe(opened.session)

      const logs = await readRpcLog(env.logPath)
      const resumeCalls = logs.filter((entry) => entry.method === 'session/resume')
      expect(resumeCalls).toHaveLength(1)
      expect(resumeCalls[0]?.params).toEqual({
        sessionId: 'dsh-sess-1',
        cwd: env.tmpDir,
        mcpServers: [],
      })
      expect(logs.some((entry) => entry.method === 'session/new')).toBe(false)
    } finally {
      await proc.stop()
      await env.cleanup()
    }
  })

  test('cleans up and falls back to session/new with contextLost: true when session/resume fails', async () => {
    const env = await createMockAgentEnv('resume-fail')
    const proc = new AcpProcess(
      { id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 },
      localUser
    )
    try {
      const opened = await proc.openSession(env.tmpDir, 'stale-dsh-sess')
      expect(opened.sessionId).toBe('dsh-new-1')
      expect(opened.contextLost).toBe(true)
      expect(opened.reloaded).toBe(true)
      expect(proc.getSession('stale-dsh-sess')).toBeUndefined()
      expect(proc.getSession('dsh-new-1')).toBeDefined()

      const logs = await readRpcLog(env.logPath)
      expect(logs.map((entry) => entry.method)).toEqual([
        'initialize',
        'session/resume',
        'session/new',
      ])
    } finally {
      await proc.stop()
      await env.cleanup()
    }
  })
})

describe('ACP session/close protocol', () => {
  const localUser = os.userInfo().username

  test('AcpProcess.closeSession removes local session and sends session/close only when capability is advertised', async () => {
    const envWithClose = await createMockAgentEnv('resume-ok')
    const procWithClose = new AcpProcess(
      { id: 'dsh', name: 'DeepSeek Harness', command: envWithClose.command, idleMinutes: 0 },
      localUser
    )
    const envNoClose = await createMockAgentEnv('no-close')
    const procNoClose = new AcpProcess(
      { id: 'dsh', name: 'DeepSeek Harness', command: envNoClose.command, idleMinutes: 0 },
      localUser
    )
    try {
      const s1 = await procWithClose.openSession(envWithClose.tmpDir)
      expect(procWithClose.getSession(s1.sessionId)).toBeDefined()
      await procWithClose.closeSession(s1.sessionId)
      expect(procWithClose.getSession(s1.sessionId)).toBeUndefined()

      const closeLogs = (await readRpcLog(envWithClose.logPath)).filter(
        (entry) => entry.method === 'session/close'
      )
      expect(closeLogs).toEqual([{ method: 'session/close', params: { sessionId: s1.sessionId } }])

      const s2 = await procNoClose.openSession(envNoClose.tmpDir)
      expect(procNoClose.getSession(s2.sessionId)).toBeDefined()
      await procNoClose.closeSession(s2.sessionId)
      expect(procNoClose.getSession(s2.sessionId)).toBeUndefined()

      const noCloseLogs = (await readRpcLog(envNoClose.logPath)).filter(
        (entry) => entry.method === 'session/close'
      )
      expect(noCloseLogs).toHaveLength(0)
    } finally {
      await procWithClose.stop()
      await procNoClose.stop()
      await envWithClose.cleanup()
      await envNoClose.cleanup()
    }
  })

  test('AcpChatService calls closeSession on deleteChat, resetContext, and archiving updateChat', async () => {
    const env = await createMockAgentEnv('resume-ok')
    const db = new SQLiteDatabase(':memory:')
    const service = new AcpChatService(db, {
      specs: [{ id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 }],
    })
    try {
      const createBoundChat = async (title: string) => {
        const chat = service.createChat({
          systemUser: localUser,
          agentId: 'dsh',
          cwd: env.tmpDir,
          title,
        })
        await service.sendMessage(chat.id, localUser, { text: 'hello' })
        await waitFor(
          () => {
            const detail = service.getChatDetail(chat.id, localUser)
            return Boolean(detail?.acpSessionId) && !detail?.activeTurn
          },
          `chat ${title} turn completion`
        )
        return service.getChatDetail(chat.id, localUser)!
      }

      const archivedChat = await createBoundChat('Archive Target')
      const resetChat = await createBoundChat('Reset Target')
      const deleteTarget = await createBoundChat('Delete Target')

      await service.updateChat(archivedChat.id, localUser, { archived: true })
      await service.resetContext(resetChat.id, localUser)
      expect(service.deleteChat(deleteTarget.id, localUser)).toBe(true)

      await waitFor(async () => {
        const logs = await readRpcLog(env.logPath)
        const closedIds = logs
          .filter((entry) => entry.method === 'session/close')
          .map((entry) => entry.params?.sessionId)
        return (
          closedIds.includes(archivedChat.acpSessionId) &&
          closedIds.includes(resetChat.acpSessionId) &&
          closedIds.includes(deleteTarget.acpSessionId)
        )
      }, 'session/close calls for archive, reset, and delete')
    } finally {
      await service.shutdown()
      db.close()
      await env.cleanup()
    }
  })
})

describe('ACP session/list absolute cwd guard', () => {
  const localUser = os.userInfo().username

  test('passes { cwd } only for absolute paths and {} for relative, ~, or empty paths', async () => {
    const env = await createMockAgentEnv('resume-ok')
    const proc = new AcpProcess(
      { id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 },
      localUser
    )
    try {
      const absResult = await proc.listSessions(env.tmpDir)
      expect(absResult).toHaveLength(1)
      await proc.listSessions('relative/subdir')
      await proc.listSessions('~/projects')
      await proc.listSessions('')

      const listCalls = (await readRpcLog(env.logPath)).filter(
        (entry) => entry.method === 'session/list'
      )
      expect(listCalls.map((entry) => entry.params)).toEqual([
        { cwd: env.tmpDir },
        {},
        {},
        {},
      ])
    } finally {
      await proc.stop()
      await env.cleanup()
    }
  })
})

describe('ActiveTurn permission fallback to matching tool call', () => {
  test('falls back to matching tool part title and input when toolCall omits title and rawInput', async () => {
    const turn = new ActiveTurn('chat-dsh-perm')
    turn.applyUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'Execute shell command',
      rawInput: { command: 'bun test' },
    })

    const permPromise = turn.askPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    })

    const permPart = turn.parts.find((p) => p.type === 'permission')
    expect(permPart).toBeDefined()
    if (!permPart || permPart.type !== 'permission') throw new Error('Expected permission part')
    expect(permPart.title).toBe('Execute shell command')
    expect(permPart.description).toContain('bun test')

    turn.answerPermission(permPart.requestId, 'allow')
    expect(await permPromise).toBe('allow')
  })

  test('uses default permission title when toolCallId does not match any tool part', async () => {
    const turn = new ActiveTurn('chat-dsh-perm-miss')
    const permPromise = turn.askPermission({
      toolCall: { toolCallId: 'nonexistent-tc' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    })

    const permPart = turn.parts.find((p) => p.type === 'permission')
    expect(permPart).toBeDefined()
    if (!permPart || permPart.type !== 'permission') throw new Error('Expected permission part')
    expect(permPart.title).toBe('Permission requested')
    expect(permPart.description).toBeUndefined()

    turn.answerPermission(permPart.requestId, 'allow')
    expect(await permPromise).toBe('allow')
  })
})

describe('dsh agent detection and database support', () => {
  test('recognizes dsh in shared types and inferAgentType', () => {
    const agentType: AgentType = 'dsh'
    const acpId: AcpAgentId = 'dsh'
    expect(agentType).toBe('dsh')
    expect(acpId).toBe('dsh')
    expect(inferAgentType('dsh --profile acp')).toBe('dsh')
    expect(inferAgentType('/home/zyh/.local/bin/dsh')).toBe('dsh')
  })

  test('allows dsh in new agent_sessions table and migrates older table without dsh CHECK constraint', async () => {
    const memDb = initDatabase({ path: ':memory:' })
    try {
      const inserted = memDb.insertSession({
        sessionId: 'dsh-mem-1',
        logFilePath: '/tmp/dsh-mem-1.jsonl',
        projectPath: '/tmp/proj',
        slug: null,
        agentType: 'dsh',
        displayName: 'dsh-session',
        createdAt: '2026-12-30T00:00:00.000Z',
        lastActivityAt: '2026-12-30T00:00:00.000Z',
        lastUserMessage: null,
        currentWindow: null,
        isPinned: false,
        lastResumeError: null,
        lastKnownLogSize: null,
        isCodexExec: false,
        launchCommand: 'dsh --profile acp',
      })
      expect(inserted.agentType).toBe('dsh')
      expect(memDb.getSessionById('dsh-mem-1')?.agentType).toBe('dsh')
    } finally {
      memDb.close()
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-dsh-db-migrate-'))
    tempDirs.push(tmpDir)
    const dbPath = path.join(tmpDir, 'legacy.db')
    const raw = new SQLiteDatabase(dbPath)
    raw.exec(`
      CREATE TABLE agent_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT UNIQUE,
        log_file_path TEXT NOT NULL UNIQUE,
        project_path TEXT,
        agent_type TEXT NOT NULL CHECK (agent_type IN ('claude', 'claude-rp', 'codex', 'pi', 'agy')),
        display_name TEXT,
        created_at TEXT NOT NULL,
        last_activity_at TEXT NOT NULL,
        last_user_message TEXT,
        current_window TEXT,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        last_resume_error TEXT,
        wake_started_at TEXT,
        last_known_log_size INTEGER,
        is_codex_exec INTEGER NOT NULL DEFAULT 0,
        slug TEXT,
        launch_command TEXT,
        slot TEXT
      );
      INSERT INTO agent_sessions (
        session_id, log_file_path, project_path, agent_type, display_name,
        created_at, last_activity_at, is_pinned, is_codex_exec, slot
      ) VALUES (
        'legacy-agy-1', '/tmp/legacy-agy-1.jsonl', '/tmp/proj', 'agy', 'legacy-agy',
        '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z', 0, 0, 'slot-a'
      );
    `)
    raw.close()

    const migratedDb = initDatabase({ path: dbPath })
    try {
      const legacy = migratedDb.getSessionById('legacy-agy-1')
      expect(legacy?.agentType).toBe('agy')
      expect(legacy?.slot).toBe('slot-a')

      const inserted = migratedDb.insertSession({
        sessionId: 'dsh-migrated-1',
        logFilePath: '/tmp/dsh-migrated-1.jsonl',
        projectPath: '/tmp/proj',
        slug: null,
        agentType: 'dsh',
        displayName: 'dsh-migrated',
        createdAt: '2026-12-30T00:00:00.000Z',
        lastActivityAt: '2026-12-30T00:00:00.000Z',
        lastUserMessage: null,
        currentWindow: null,
        isPinned: false,
        lastResumeError: null,
        lastKnownLogSize: null,
        isCodexExec: false,
        launchCommand: 'dsh',
      })
      expect(inserted.agentType).toBe('dsh')
    } finally {
      migratedDb.close()
    }
  })
})

describe('dsh mid-turn message insertion (cancel_and_drain)', () => {
  const localUser = os.userInfo().username

  test('sending a message mid-turn on dsh (steeringMode=none) cancels the active turn and immediately drains the inserted message on the same session', async () => {
    const env = await createMockAgentEnv('steer-cancel')
    const db = new SQLiteDatabase(':memory:')
    const service = new AcpChatService(db, {
      specs: [{ id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 }],
    })
    try {
      const chat = service.createChat({
        systemUser: localUser,
        agentId: 'dsh',
        cwd: env.tmpDir,
        title: 'DSH Insert Test',
      })

      await service.sendMessage(chat.id, localUser, { text: 'LONG_RUNNING task' })

      // Wait until first prompt has reached the mock dsh agent and streamed partial output.
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        const detail = service.getChatDetail(chat.id, localUser)
        if (detail?.activeTurn?.parts.some((p) => p.type === 'text' && p.text.includes('partial-before-insert'))) {
          break
        }
        await Bun.sleep(15)
      }

      // Insert a follow-up message while dsh is actively running.
      const insertRes = await service.sendMessage(chat.id, localUser, {
        text: 'INSERTED_URGENT_MSG',
      })
      expect(insertRes.queued).toBe(true)

      // Wait for cancel + immediate drain of the inserted message to finish.
      const settleDeadline = Date.now() + 3000
      while (Date.now() < settleDeadline) {
        const detail = service.getChatDetail(chat.id, localUser)
        if (
          detail &&
          !detail.activeTurn &&
          detail.messages.some((m) => m.role === 'assistant' && m.content.includes('replied:INSERTED_URGENT_MSG'))
        ) {
          break
        }
        await Bun.sleep(15)
      }

      const finalDetail = service.getChatDetail(chat.id, localUser)!
      expect(finalDetail.activeTurn).toBeNull()
      expect(finalDetail.queuedMessages).toEqual([])
      expect(finalDetail.messages.some((m) => m.content.includes('partial-before-insert'))).toBe(true)
      expect(finalDetail.messages.some((m) => m.role === 'user' && m.content === 'INSERTED_URGENT_MSG')).toBe(true)
      expect(finalDetail.messages.some((m) => m.role === 'assistant' && m.content.includes('replied:INSERTED_URGENT_MSG'))).toBe(true)

      const logs = await readRpcLog(env.logPath)
      const methods = logs.map((e) => e.method)
      expect(methods).toContain('session/cancel')
      expect(logs.filter((e) => e.method === 'session/new')).toHaveLength(1)
      expect(logs.filter((e) => e.method === 'session/prompt')).toHaveLength(2)
    } finally {
      await service.shutdown()
      db.close()
      await env.cleanup()
    }
  })
})
