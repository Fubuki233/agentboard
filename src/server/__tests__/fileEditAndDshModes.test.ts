import { Database as SQLiteDatabase } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { Session } from '@shared/types'
import { config } from '../config'
import { registerFileManagerRoutes } from '../fileManager'
import { AcpProcess } from '../acp/process'
import { ActiveTurn } from '../acp/turns'
import {
  DSH_PERMISSION_MODES,
  buildAcpSpawnArgs,
  type AcpAgentSpec,
} from '../acp/registry'
import { AcpChatService } from '../acp/service'

const MOCK_DSH_MODE_AGENT_SCRIPT = `
import fs from 'node:fs'

const logPath = process.argv[2]
const omitModes = process.argv[3] === 'omit-modes'
const requestPermission = process.argv[4] === 'ask-perm'

function logRpc(entry) {
  fs.appendFileSync(logPath, JSON.stringify({
    pid: process.pid,
    dshPermissionMode: process.env.DSH_PERMISSION_MODE ?? null,
    ...entry,
  }) + '\\n')
}

function writeLine(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

let seq = 0
let buffer = ''
let pendingPromptId = null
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

    if (msg.id !== undefined && msg.method === undefined) {
      logRpc({ kind: 'response', id: msg.id, result: msg.result ?? null })
      if (pendingPromptId !== null) {
        const sid = 'dsh-sess-' + seq
        writeLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'perm:' + JSON.stringify(msg.result?.outcome ?? null) },
            },
          },
        })
        writeLine({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } })
        pendingPromptId = null
      }
      continue
    }

    logRpc({ kind: 'request', method: msg.method, params: msg.params ?? null })

    if (msg.method === 'initialize') {
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
        },
      })
    } else if (msg.method === 'session/new') {
      seq += 1
      const result = { sessionId: 'dsh-sess-' + seq, configOptions: [] }
      if (!omitModes) {
        result.modes = {
          currentModeId: process.env.DSH_PERMISSION_MODE || 'workspace-write',
          availableModes: [
            { id: 'workspace-write', name: '工作区可写' },
            { id: 'danger-full-access', name: '完全访问' },
            { id: 'read-only', name: '只读模式' },
          ],
        }
      }
      writeLine({ jsonrpc: '2.0', id: msg.id, result })
    } else if (msg.method === 'session/set_mode') {
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: 'Method not found: session/set_mode' },
      })
    } else if (msg.method === 'session/prompt') {
      const sid = msg.params?.sessionId
      if (requestPermission) {
        pendingPromptId = msg.id
        writeLine({
          jsonrpc: '2.0',
          id: 9001,
          method: 'session/request_permission',
          params: {
            sessionId: sid,
            toolCall: { title: 'Run shell command', rawInput: { cmd: 'ls' } },
            options: [
              { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
            ],
          },
        })
      } else {
        writeLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'mode=' + (process.env.DSH_PERMISSION_MODE || '') },
            },
          },
        })
        writeLine({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    } else if (msg.method === 'session/close') {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }
})
`

interface RpcLogEntry {
  pid: number
  dshPermissionMode: string | null
  kind: 'request' | 'response'
  method?: string
  params?: Record<string, unknown> | null
  id?: number
  result?: Record<string, unknown> | null
}

async function readRpcLog(logPath: string): Promise<RpcLogEntry[]> {
  const raw = await fs.readFile(logPath, 'utf8').catch(() => '')
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RpcLogEntry)
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

describe('File preview mtime and PUT /api/files/content optimistic concurrency', () => {
  const systemUser = config.localSystemUser
  let tempRoot = ''
  let outsideDir = ''
  let session: Session
  let app: Hono

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-file-edit-'))
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-file-outside-'))
    session = {
      id: 'sess-file-edit',
      name: 'edit',
      tmuxWindow: 'agentboard:1',
      projectPath: tempRoot,
      status: 'waiting',
      lastActivity: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      source: 'managed',
      systemUser,
    }
    app = new Hono()
    registerFileManagerRoutes(app, {
      getSession: (sessionId) => (sessionId === session.id ? session : undefined),
      getSessionSystemUser: (value) => value.systemUser || systemUser,
      getSshTarget: () => null,
      getSshOptions: () => [],
    })
  })

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true })
    await fs.rm(outsideDir, { recursive: true, force: true })
  })

  test('GET /api/files/preview exposes X-Agentboard-File-Mtime-Ms matching disk mtimeMs', async () => {
    const filePath = path.join(tempRoot, 'hello.ts')
    await fs.writeFile(filePath, 'export const a = 1\n', 'utf8')
    const stats = await fs.stat(filePath)

    const qs = new URLSearchParams({ sessionId: session.id, systemUser, path: filePath })
    const res = await app.request(`/api/files/preview?${qs}`)
    expect(res.status).toBe(200)
    const headerMtime = res.headers.get('X-Agentboard-File-Mtime-Ms')
    expect(headerMtime).toBeTruthy()
    expect(Math.abs(Number(headerMtime) - stats.mtimeMs)).toBeLessThanOrEqual(0.01)
    expect(await res.text()).toBe('export const a = 1\n')
  })

  test('PUT /api/files/content validates ownership, path confinement, file target, and size limit', async () => {
    const dirPath = path.join(tempRoot, 'subdir')
    const outsideFile = path.join(outsideDir, 'secret.txt')
    const escapeSymlink = path.join(tempRoot, 'escape.txt')
    await fs.mkdir(dirPath)
    await fs.writeFile(outsideFile, 'secret', 'utf8')
    await fs.symlink(outsideFile, escapeSymlink)

    const putJson = (body: Record<string, unknown>) =>
      app.request('/api/files/content', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

    // Unknown session -> 404
    const missingSessionRes = await putJson({
      sessionId: 'unknown',
      systemUser,
      path: path.join(tempRoot, 'a.txt'),
      content: 'x',
    })
    expect(missingSessionRes.status).toBe(404)

    // Path traversal (..) -> 403
    const traversalRes = await putJson({
      sessionId: session.id,
      systemUser,
      path: path.join(tempRoot, '..', path.basename(outsideDir), 'secret.txt'),
      content: 'hacked',
    })
    expect(traversalRes.status).toBe(403)

    // Symlink escape -> 403
    const symlinkRes = await putJson({
      sessionId: session.id,
      systemUser,
      path: escapeSymlink,
      content: 'hacked',
    })
    expect(symlinkRes.status).toBe(403)
    expect(await fs.readFile(outsideFile, 'utf8')).toBe('secret')

    // Missing file and directory -> 404
    const missingFileRes = await putJson({
      sessionId: session.id,
      systemUser,
      path: path.join(tempRoot, 'does-not-exist.ts'),
      content: 'x',
    })
    expect(missingFileRes.status).toBe(404)

    const dirRes = await putJson({
      sessionId: session.id,
      systemUser,
      path: dirPath,
      content: 'x',
    })
    expect(dirRes.status).toBe(404)

    // Non-string content -> 400; oversized content (> 1 MiB) -> 413
    const validFile = path.join(tempRoot, 'valid.txt')
    await fs.writeFile(validFile, 'ok', 'utf8')
    const nonStringRes = await putJson({
      sessionId: session.id,
      systemUser,
      path: validFile,
      content: 123,
    })
    expect(nonStringRes.status).toBe(400)

    const oversizedRes = await putJson({
      sessionId: session.id,
      systemUser,
      path: validFile,
      content: 'a'.repeat(1024 * 1024 + 1),
    })
    expect(oversizedRes.status).toBe(413)
  })

  test('PUT /api/files/content returns 409 conflict when expectedMtimeMs differs without modifying disk', async () => {
    const filePath = path.join(tempRoot, 'conflict.ts')
    await fs.writeFile(filePath, 'initial\n', 'utf8')
    const oldStats = await fs.stat(filePath)

    // Advance disk mtime by 2 seconds and write external edit
    await fs.writeFile(filePath, 'external edit\n', 'utf8')
    const newerTime = new Date(oldStats.mtimeMs + 2000)
    await fs.utimes(filePath, newerTime, newerTime)
    const diskStats = await fs.stat(filePath)

    const res = await app.request('/api/files/content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.id,
        systemUser,
        path: filePath,
        content: 'my stale draft\n',
        expectedMtimeMs: oldStats.mtimeMs,
      }),
    })

    expect(res.status).toBe(409)
    const payload = (await res.json()) as {
      error: string
      message: string
      diskMtimeMs: number
      diskContent: string
    }
    expect(payload.error).toBe('conflict')
    expect(typeof payload.message).toBe('string')
    expect(Math.abs(payload.diskMtimeMs - diskStats.mtimeMs)).toBeLessThanOrEqual(1)
    expect(payload.diskContent).toBe('external edit\n')
    expect(await fs.readFile(filePath, 'utf8')).toBe('external edit\n')
  })

  test('PUT /api/files/content writes atomically on matching expectedMtimeMs and when force is true', async () => {
    const filePath = path.join(tempRoot, 'save.ts')
    await fs.writeFile(filePath, 'v1', 'utf8')
    const stats1 = await fs.stat(filePath)

    const okRes = await app.request('/api/files/content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.id,
        systemUser,
        path: filePath,
        content: 'v2-updated',
        expectedMtimeMs: stats1.mtimeMs,
      }),
    })
    expect(okRes.status).toBe(200)
    const okPayload = (await okRes.json()) as {
      ok: boolean
      path: string
      mtimeMs: number
      size: number
    }
    expect(okPayload.ok).toBe(true)
    expect(okPayload.path).toBe(filePath)
    expect(okPayload.size).toBe(Buffer.byteLength('v2-updated', 'utf8'))
    expect(await fs.readFile(filePath, 'utf8')).toBe('v2-updated')

    // No temp files left behind in directory
    const dirEntries = await fs.readdir(tempRoot)
    expect(dirEntries).toEqual(['save.ts'])

    // Force overwrite even with stale expectedMtimeMs
    const forceRes = await app.request('/api/files/content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.id,
        systemUser,
        path: filePath,
        content: 'v3-forced',
        expectedMtimeMs: stats1.mtimeMs - 5000,
        force: true,
      }),
    })
    expect(forceRes.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf8')).toBe('v3-forced')
  })
})

describe('dsh 3-preset permission modes and process pooling', () => {
  const localUser = config.localSystemUser
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  async function createDshMockEnv(opts: { omitModes?: boolean; askPerm?: boolean } = {}) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-dsh-modes-'))
    const scriptPath = path.join(tmpDir, 'mock-dsh-acp.mjs')
    const logPath = path.join(tmpDir, 'rpc.jsonl')
    await fs.writeFile(scriptPath, MOCK_DSH_MODE_AGENT_SCRIPT, 'utf8')
    await fs.writeFile(logPath, '', 'utf8')
    cleanups.push(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true })
    })
    return {
      tmpDir,
      logPath,
      command: [
        process.execPath,
        scriptPath,
        logPath,
        opts.omitModes ? 'omit-modes' : 'with-modes',
        opts.askPerm ? 'ask-perm' : 'no-perm',
      ],
    }
  }

  test('DSH_PERMISSION_MODES exposes 3 presets and buildAcpSpawnArgs propagates spec.env locally and remotely', () => {
    expect(DSH_PERMISSION_MODES.available.map((m) => m.id)).toEqual([
      'workspace-write',
      'danger-full-access',
      'read-only',
    ])
    expect(DSH_PERMISSION_MODES.current).toBe('workspace-write')

    const spec: AcpAgentSpec = {
      id: 'dsh',
      name: 'DeepSeek Harness',
      command: ['dsh', 'acp'],
      idleMinutes: 0,
      env: { DSH_PERMISSION_MODE: 'read-only' },
    }

    const localArgs = buildAcpSpawnArgs(spec, localUser, os.tmpdir())
    expect(localArgs.isLocal).toBe(true)
    expect(localArgs.cmd).toEqual(['dsh', 'acp'])
    expect(localArgs.env?.DSH_PERMISSION_MODE).toBe('read-only')

    const remoteArgs = buildAcpSpawnArgs(spec, `${localUser}-remote-test`, '/tmp/work')
    expect(remoteArgs.isLocal).toBe(false)
    expect(remoteArgs.cmd[0]).toBe('ssh')
    const remoteScript = remoteArgs.cmd.at(-1) ?? ''
    expect(remoteScript).toContain('exec env DSH_PERMISSION_MODE=')
    expect(remoteScript).toContain('read-only')
  })

  test('AcpChatService.listAgents exposes dsh modes pre-start and pools dsh processes by DSH_PERMISSION_MODE', async () => {
    const env = await createDshMockEnv()
    const db = new SQLiteDatabase(':memory:')
    const service = new AcpChatService(db, {
      specs: [{ id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 }],
    })
    cleanups.push(async () => {
      await service.shutdown()
      db.close()
    })

    const agentsBefore = service.listAgents(localUser)
    const dshAgent = agentsBefore.find((a) => a.id === 'dsh')
    expect(dshAgent?.running).toBe(false)
    expect(dshAgent?.modes?.available.map((m) => m.id)).toEqual([
      'workspace-write',
      'danger-full-access',
      'read-only',
    ])

    const chatReadOnly = service.createChat({
      systemUser: localUser,
      agentId: 'dsh',
      cwd: env.tmpDir,
      title: 'Read Only Chat',
    })
    const chatDanger = service.createChat({
      systemUser: localUser,
      agentId: 'dsh',
      cwd: env.tmpDir,
      title: 'Danger Chat',
    })

    await service.updateChat(chatReadOnly.id, localUser, { modeId: 'read-only' })
    await service.updateChat(chatDanger.id, localUser, { modeId: 'danger-full-access' })

    await service.sendMessage(chatReadOnly.id, localUser, { text: 'check ro' })
    await service.sendMessage(chatDanger.id, localUser, { text: 'check danger' })

    await waitFor(() => {
      const d1 = service.getChatDetail(chatReadOnly.id, localUser)
      const d2 = service.getChatDetail(chatDanger.id, localUser)
      return Boolean(d1?.acpSessionId && !d1.activeTurn && d2?.acpSessionId && !d2.activeTurn)
    }, 'both dsh pooled turns')

    const logs = await readRpcLog(env.logPath)
    const roPrompts = logs.filter((l) => l.method === 'session/prompt' && l.dshPermissionMode === 'read-only')
    const dangerPrompts = logs.filter((l) => l.method === 'session/prompt' && l.dshPermissionMode === 'danger-full-access')
    expect(roPrompts).toHaveLength(1)
    expect(dangerPrompts).toHaveLength(1)
    expect(roPrompts[0]!.pid).not.toBe(dangerPrompts[0]!.pid)
  })

  test('AcpProcess synthesizes dsh modes, switches locally without session/set_mode RPC, and auto-approves danger-full-access permissions', async () => {
    const env = await createDshMockEnv({ omitModes: true, askPerm: true })
    const proc = new AcpProcess(
      {
        id: 'dsh',
        name: 'DeepSeek Harness',
        command: env.command,
        idleMinutes: 0,
        env: { DSH_PERMISSION_MODE: 'workspace-write' },
      },
      localUser
    )
    cleanups.push(async () => {
      await proc.stop()
    })

    const opened = await proc.openSession(env.tmpDir)
    expect(opened.session.modes?.current).toBe('workspace-write')
    expect(opened.session.modes?.available.map((m) => m.id)).toEqual([
      'workspace-write',
      'danger-full-access',
      'read-only',
    ])

    const updated = await proc.setMode(opened.sessionId, 'danger-full-access')
    expect(updated?.current).toBe('danger-full-access')

    // Verify no session/set_mode RPC was emitted for valid dsh preset
    const logsAfterSet = await readRpcLog(env.logPath)
    expect(logsAfterSet.some((l) => l.method === 'session/set_mode')).toBe(false)

    // Trigger prompt that asks permission -> should auto-approve with first allow option ('allow-once')
    const turn = new ActiveTurn('chat-auto-perm')
    await proc.prompt(opened.sessionId, turn, [{ type: 'text', text: 'run' }])

    const logsAfterPrompt = await readRpcLog(env.logPath)
    const permResponses = logsAfterPrompt.filter((l) => l.kind === 'response' && l.id === 9001)
    expect(permResponses).toHaveLength(1)
    expect(permResponses[0]!.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    })
  })

  test('updateChat on unopened dsh chat stores modeId without spawning and later opens on that mode pool', async () => {
    const env = await createDshMockEnv()
    const db = new SQLiteDatabase(':memory:')
    const service = new AcpChatService(db, {
      specs: [{ id: 'dsh', name: 'DeepSeek Harness', command: env.command, idleMinutes: 0 }],
    })
    cleanups.push(async () => {
      await service.shutdown()
      db.close()
    })

    const chat = service.createChat({
      systemUser: localUser,
      agentId: 'dsh',
      cwd: env.tmpDir,
      title: 'Deferred Pool Chat',
    })
    expect(chat.acpSessionId).toBeNull()

    const updated = await service.updateChat(chat.id, localUser, { modeId: 'read-only' })
    expect(updated?.modeId).toBe('read-only')
    expect(updated?.modes?.current).toBe('read-only')
    expect(updated?.acpSessionId).toBeNull()

    // No process spawned yet
    expect(service.listAgents(localUser).find((a) => a.id === 'dsh')?.running).toBe(false)
    expect(await readRpcLog(env.logPath)).toHaveLength(0)

    // Later sendMessage opens session on the read-only pool
    await service.sendMessage(chat.id, localUser, { text: 'hello ro' })
    await waitFor(() => {
      const detail = service.getChatDetail(chat.id, localUser)
      return Boolean(detail?.acpSessionId && !detail.activeTurn)
    }, 'deferred read-only turn')

    const logs = await readRpcLog(env.logPath)
    expect(logs.some((l) => l.method === 'session/new' && l.dshPermissionMode === 'read-only')).toBe(true)
    expect(logs.some((l) => l.method === 'session/prompt' && l.dshPermissionMode === 'read-only')).toBe(true)
  })
})
