import { describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startAcpDaemon } from '../acp/daemon'
import {
  defaultGenerationsPath,
  listNotificationSockets,
  pruneDeadGenerations,
  readGenerationManifest,
  registerGeneration,
  resolveRouteForRequest,
  unregisterGeneration,
  updateGeneration,
  type AcpGenerationManifest,
} from '../acp/generations'
import { AcpProcess } from '../acp/process'
import {
  createAcpProxyRoutes,
  subscribeAcpDaemonNotifications,
} from '../acp/proxy'
import { AcpChatService } from '../acp/service'
import { ActiveTurn } from '../acp/turns'
import {
  buildFrozenDaemonBundle,
  createGenerationId,
  pruneUnusedReleases,
  resolveRolloutPaths,
} from '../../../scripts/rollout-acp'

const enc = new TextEncoder()

async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 4000, stepMs = 20): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cond()) return true
    await new Promise((r) => setTimeout(r, stepMs))
  }
  return Boolean(await cond())
}

function startMockUnixServer(
  socketPath: string,
  handler: (req: Request) => Response | Promise<Response>
) {
  const serveOptions = {
    unix: socketPath,
    idleTimeout: 0,
    fetch: handler,
  }
  return Bun.serve(serveOptions as unknown as Parameters<typeof Bun.serve>[0])
}

/**
 * Tiny mock ACP agent script supporting:
 * - initialize, session/new, session/prompt (holds turn open until prompt text includes "quick" or a flag file is created)
 * - special prompt commands:
 *   - "spawn-nonshell": spawns a depth-1 worker that spawns a depth-2 `sleep 30` (non-shell)
 *   - "spawn-shell": spawns a depth-1 worker that spawns a depth-2 `sh -c "sleep 30"` (shell)
 *   - "kill-children": kills spawned worker
 *   - "emit-task": emits async_task_spawned (keeps task running until "finish-task")
 *   - "finish-task": emits async_task_state_update state=completed
 *   - "hold:<flagPath>": stays in prompt turn until <flagPath> exists on disk
 */
const MOCK_DRAIN_AGENT_SCRIPT = `
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

let sessionCounter = 0
let workerProc = null

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

function killWorker() {
  if (workerProc && workerProc.pid) {
    try { process.kill(-workerProc.pid, 'SIGKILL') } catch {}
    try { workerProc.kill('SIGKILL') } catch {}
    workerProc = null
  }
}

process.on('SIGTERM', () => {
  killWorker()
  process.exit(0)
})

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { return }

  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    return
  }

  if (msg.method === 'session/new') {
    sessionCounter += 1
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-' + sessionCounter } })
    return
  }

  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }

  if (msg.method === 'session/prompt') {
    const sid = msg.params?.sessionId || 'sess-1'
    const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : []
    const text = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join(' ')

    if (text.includes('spawn-nonshell')) {
      killWorker()
      workerProc = spawn(
        process.execPath,
        ['-e', 'const { spawn } = require("node:child_process"); const c = spawn("sleep", ["30"]); process.on("SIGTERM", () => { try { c.kill("SIGKILL"); } catch {} process.exit(0); }); setInterval(() => {}, 1000);'],
        { stdio: 'ignore', detached: true }
      )
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }

    if (text.includes('spawn-shell')) {
      killWorker()
      workerProc = spawn(
        process.execPath,
        ['-e', 'const { spawn } = require("node:child_process"); const c = spawn("sh", ["-c", "sleep 30"]); process.on("SIGTERM", () => { try { c.kill("SIGKILL"); } catch {} process.exit(0); }); setInterval(() => {}, 1000);'],
        { stdio: 'ignore', detached: true }
      )
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }

    if (text.includes('kill-children')) {
      killWorker()
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }

    if (text.includes('emit-task')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'async_task_spawned',
            asyncTaskId: 'task-bg-1',
            taskType: 'shell',
            name: 'Background job',
          },
        },
      })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }

    if (text.includes('finish-task')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'async_task_state_update',
            asyncTaskId: 'task-bg-1',
            taskType: 'shell',
            state: 'completed',
          },
        },
      })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }

    const holdMatch = text.match(/hold:(\\S+)/)
    if (holdMatch) {
      const flagPath = holdMatch[1]
      const timer = setInterval(() => {
        if (fs.existsSync(flagPath)) {
          clearInterval(timer)
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }
      }, 20)
      return
    }

    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
  }
})
`

describe('ACP versioned generations & draining (Option A)', () => {
  test('1. manifest CRUD, atomic updates, and dead-generation pruning', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-manifest-'))
    const sock1 = path.join(tmpDir, 'gen-1.sock')
    const sock2 = path.join(tmpDir, 'gen-2.sock')
    const deadSock = path.join(tmpDir, 'gen-dead.sock')
    const manifestPath = defaultGenerationsPath(path.join(tmpDir, 'acp.sock'))
    expect(manifestPath).toBe(path.join(tmpDir, 'acp-generations.json'))

    const s1 = startMockUnixServer(sock1, () => new Response('ok'))
    const s2 = startMockUnixServer(sock2, () => new Response('ok'))
    try {
      const m1 = registerGeneration(
        manifestPath,
        {
          id: 'gen-1',
          socketPath: sock1,
          version: 'v1',
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )
      expect(m1.primaryId).toBe('gen-1')
      expect(m1.generations).toHaveLength(1)

      registerGeneration(
        manifestPath,
        {
          id: 'gen-2',
          socketPath: sock2,
          version: 'v2',
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )
      const updated = updateGeneration(manifestPath, 'gen-1', {
        status: 'draining',
        drainingSince: new Date().toISOString(),
        ownedChatIds: ['chat-a', 'chat-a', 'chat-b'],
      })
      expect(updated.primaryId).toBe('gen-2')
      expect(updated.generations.find((g) => g.id === 'gen-1')?.ownedChatIds).toEqual([
        'chat-a',
        'chat-b',
      ])

      // Add an unreachable dead generation (dead PID & missing socket) and prune it.
      registerGeneration(
        manifestPath,
        {
          id: 'gen-dead',
          socketPath: deadSock,
          version: 'v0',
          pid: 9999999,
          startedAt: new Date().toISOString(),
          status: 'draining',
          ownedChatIds: ['chat-dead'],
        },
        { setPrimary: false }
      )
      const pruned = pruneDeadGenerations(manifestPath)
      expect(pruned.generations.map((g) => g.id)).toEqual(['gen-1', 'gen-2'])

      const afterUnregister = unregisterGeneration(manifestPath, 'gen-2')
      expect(afterUnregister.generations.map((g) => g.id)).toEqual(['gen-1'])
      // Primary falls back to null since gen-1 is draining (not active).
      expect(afterUnregister.primaryId).toBeNull()

      const diskManifest = readGenerationManifest(manifestPath)
      expect(diskManifest?.generations.map((g) => g.id)).toEqual(['gen-1'])
    } finally {
      await s1.stop(true)
      await s2.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('2. pure routing and notification socket listing with fallback', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-route-'))
    const fallbackSock = path.join(tmpDir, 'acp.sock')
    const primarySock = path.join(tmpDir, 'gen-new.sock')
    const drainingSock = path.join(tmpDir, 'gen-old.sock')

    expect(resolveRouteForRequest(null, fallbackSock, '/api/chats/c1')).toEqual({
      socketPath: fallbackSock,
      generationId: null,
      isDraining: false,
    })
    expect(listNotificationSockets(null, fallbackSock)).toEqual([fallbackSock])

    const sPrimary = startMockUnixServer(primarySock, () => new Response('primary'))
    const sDraining = startMockUnixServer(drainingSock, () => new Response('draining'))
    try {
      const manifest: AcpGenerationManifest = {
        version: 1,
        primaryId: 'gen-new',
        updatedAt: new Date().toISOString(),
        generations: [
          {
            id: 'gen-old',
            socketPath: drainingSock,
            pid: process.pid,
            startedAt: new Date().toISOString(),
            status: 'draining',
            ownedChatIds: ['chat-old'],
          },
          {
            id: 'gen-new',
            socketPath: primarySock,
            pid: process.pid,
            startedAt: new Date().toISOString(),
            status: 'active',
            ownedChatIds: [],
          },
        ],
      }

      for (const p of [
        '/api/chats/chat-old',
        '/api/chats/chat-old/messages',
        '/api/chats/chat-old/stream',
        '/api/chats/chat-old/stop',
        '/api/chats/chat-old/permission',
        '/api/chats/chat-old/tasks',
      ]) {
        expect(resolveRouteForRequest(manifest, fallbackSock, p)).toEqual({
          socketPath: drainingSock,
          generationId: 'gen-old',
          isDraining: true,
        })
      }

      for (const p of [
        '/api/chats/chat-new',
        '/api/chats/chat-new/messages',
        '/api/chats',
        '/api/acp/agents',
        '/api/acp/status',
      ]) {
        expect(resolveRouteForRequest(manifest, fallbackSock, p)).toEqual({
          socketPath: primarySock,
          generationId: 'gen-new',
          isDraining: false,
        })
      }

      expect(listNotificationSockets(manifest, fallbackSock)).toEqual([primarySock, drainingSock])
    } finally {
      await sPrimary.stop(true)
      await sDraining.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('3. AcpProcess.hasActiveDrainWork detects turns, tracked tasks, and shell descendants but ignores non-shell children', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-proc-'))
    const scriptPath = path.join(tmpDir, 'mock-agent.mjs')
    const flagPath = path.join(tmpDir, 'turn.flag')
    await fs.writeFile(scriptPath, MOCK_DRAIN_AGENT_SCRIPT, 'utf8')

    const proc = new AcpProcess(
      {
        id: 'mock-drain',
        name: 'Mock Drain',
        command: [process.execPath, scriptPath],
        idleMinutes: 10,
      },
      os.userInfo().username
    )

    try {
      await proc.ensureStarted(tmpDir)
      const { sessionId } = await proc.openSession(tmpDir)
      expect(proc.hasActiveDrainWork()).toBe(false)

      // Depth-2 non-shell child (`sleep`) should NOT count as active drain work.
      await proc.prompt(sessionId, new ActiveTurn('t1'), [{ type: 'text', text: 'spawn-nonshell' }])
      await new Promise((r) => setTimeout(r, 150))
      expect(proc.hasActiveDrainWork()).toBe(false)

      // Depth-2 shell child (`sh -c "sleep 30"`) MUST count as active drain work.
      await proc.prompt(sessionId, new ActiveTurn('t2'), [{ type: 'text', text: 'spawn-shell' }])
      expect(await waitFor(() => proc.hasActiveDrainWork(), 3000)).toBe(true)

      await proc.prompt(sessionId, new ActiveTurn('t3'), [{ type: 'text', text: 'kill-children' }])
      expect(await waitFor(() => !proc.hasActiveDrainWork(), 3000)).toBe(true)

      // Tracked background task keeps hasActiveDrainWork() true until completed.
      await proc.prompt(sessionId, new ActiveTurn('t4'), [{ type: 'text', text: 'emit-task' }])
      expect(await waitFor(() => proc.hasActiveDrainWork(), 2000)).toBe(true)

      await proc.prompt(sessionId, new ActiveTurn('t5'), [{ type: 'text', text: 'finish-task' }])
      expect(await waitFor(() => !proc.hasActiveDrainWork(), 2000)).toBe(true)

      // Active turn keeps hasActiveDrainWork() true while running.
      const holdPromise = proc.prompt(sessionId, new ActiveTurn('t6'), [
        { type: 'text', text: `hold:${flagPath}` },
      ])
      expect(await waitFor(() => proc.hasActiveDrainWork(), 2000)).toBe(true)
      await fs.writeFile(flagPath, 'done', 'utf8')
      await holdPromise
      expect(proc.hasActiveDrainWork()).toBe(false)
    } finally {
      await proc.stop()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('4. AcpChatService.startDrain immediately drains when nothing is busy', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-idle-drain-'))
    const scriptPath = path.join(tmpDir, 'mock-agent.mjs')
    await fs.writeFile(scriptPath, MOCK_DRAIN_AGENT_SCRIPT, 'utf8')

    const db = new SQLiteDatabase(':memory:')
    const user = os.userInfo().username
    const service = new AcpChatService(db, {
      specs: [
        {
          id: 'mock-idle',
          name: 'Mock Idle',
          command: [process.execPath, scriptPath],
          idleMinutes: 10,
        },
      ],
    })

    try {
      const chat = service.createChat({ systemUser: user, agentId: 'mock-idle', cwd: tmpDir })
      await service.sendMessage(chat.id, user, { text: 'quick hello' })
      await waitFor(() => !service.getChatDetail(chat.id, user)?.activeTurn, 3000)

      expect(service.getOwnedChatIds()).toContain(chat.id)

      let drainedCalled = 0
      const res = await service.startDrain({
        graceMs: 500,
        pollMs: 30,
        onDrained: () => {
          drainedCalled += 1
        },
      })
      expect(res.draining).toBe(true)
      expect(res.drained).toBe(true)
      expect(res.ownedChatIds).toEqual([])
      expect(service.getOwnedChatIds()).toEqual([])
      expect(drainedCalled).toBe(1)
    } finally {
      await service.shutdown()
      db.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('5. AcpChatService.startDrain releases idle processes, keeps busy process, and completes after graceMs', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-busy-drain-'))
    const scriptPath = path.join(tmpDir, 'mock-agent.mjs')
    const flagPath = path.join(tmpDir, 'busy.flag')
    await fs.writeFile(scriptPath, MOCK_DRAIN_AGENT_SCRIPT, 'utf8')

    const db = new SQLiteDatabase(':memory:')
    const user = os.userInfo().username
    const service = new AcpChatService(db, {
      specs: [
        {
          id: 'agent-idle',
          name: 'Idle Agent',
          command: [process.execPath, scriptPath],
          idleMinutes: 10,
        },
        {
          id: 'agent-busy',
          name: 'Busy Agent',
          command: [process.execPath, scriptPath],
          idleMinutes: 10,
        },
      ],
    })

    try {
      const idleChat = service.createChat({ systemUser: user, agentId: 'agent-idle', cwd: tmpDir })
      await service.sendMessage(idleChat.id, user, { text: 'quick ping' })
      await waitFor(() => !service.getChatDetail(idleChat.id, user)?.activeTurn, 3000)

      const busyChat = service.createChat({ systemUser: user, agentId: 'agent-busy', cwd: tmpDir })
      await service.sendMessage(busyChat.id, user, { text: `hold:${flagPath}` })
      await waitFor(() => Boolean(service.getChatDetail(busyChat.id, user)?.activeTurn), 3000)

      const ownershipHistory: string[][] = []
      let drainedCount = 0
      const startRes = await service.startDrain({
        graceMs: 120,
        pollMs: 30,
        onOwnershipChange: (ids) => {
          ownershipHistory.push([...ids])
        },
        onDrained: () => {
          drainedCount += 1
        },
      })

      expect(startRes.drained).toBe(false)
      // Idle process was released right away; only busyChat remains owned.
      expect(startRes.ownedChatIds).toEqual([busyChat.id])
      expect(drainedCount).toBe(0)

      // Finish the active turn; graceMs must elapse before drain finishes.
      await fs.writeFile(flagPath, 'release', 'utf8')
      expect(await waitFor(() => drainedCount === 1, 4000)).toBe(true)
      expect(service.getOwnedChatIds()).toEqual([])
      expect(ownershipHistory.some((ids) => ids.includes(busyChat.id))).toBe(true)
      expect(ownershipHistory[ownershipHistory.length - 1]).toEqual([])
    } finally {
      await fs.writeFile(flagPath, 'release', 'utf8').catch(() => {})
      await service.shutdown()
      db.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('6. startAcpDaemon generation registration, /health, /internal/owned-chats, /internal/drain, and unregister on stop', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-daemon-'))
    const socketPath = path.join(tmpDir, 'gen-d1.sock')
    const generationsPath = path.join(tmpDir, 'acp-generations.json')
    const scriptPath = path.join(tmpDir, 'mock-agent.mjs')
    const flagPath = path.join(tmpDir, 'daemon.flag')
    await fs.writeFile(scriptPath, MOCK_DRAIN_AGENT_SCRIPT, 'utf8')

    const db = new SQLiteDatabase(':memory:')
    const user = os.userInfo().username
    let drainedTriggered = 0

    const daemon = startAcpDaemon({
      socketPath,
      sqlite: db,
      generationId: 'gen-d1',
      generationsPath,
      version: 'abc1234',
      bundlePath: '/tmp/fake/daemon.js',
      registerAsPrimary: true,
      drainGraceMs: 80,
      onDrained: () => {
        drainedTriggered += 1
      },
      specs: [
        {
          id: 'mock-d',
          name: 'Mock Daemon',
          command: [process.execPath, scriptPath],
          idleMinutes: 10,
        },
      ],
    })

    try {
      const manifestOnStart = readGenerationManifest(generationsPath)
      expect(manifestOnStart?.primaryId).toBe('gen-d1')
      expect(manifestOnStart?.generations[0]?.version).toBe('abc1234')

      const chat = daemon.service.createChat({ systemUser: user, agentId: 'mock-d', cwd: tmpDir })
      await daemon.service.sendMessage(chat.id, user, { text: `hold:${flagPath}` })
      await waitFor(() => daemon.service.getOwnedChatIds().includes(chat.id), 3000)

      const healthRes = await fetch('http://localhost/health', {
        unix: socketPath,
      } as RequestInit & { unix: string })
      expect(healthRes.status).toBe(200)
      const healthBody = (await healthRes.json()) as {
        ok: boolean
        generationId: string
        version: string
        pid: number
        draining: boolean
        ownedChatIds: string[]
      }
      expect(healthBody.ok).toBe(true)
      expect(healthBody.generationId).toBe('gen-d1')
      expect(healthBody.version).toBe('abc1234')
      expect(healthBody.pid).toBe(process.pid)
      expect(healthBody.draining).toBe(false)
      expect(healthBody.ownedChatIds).toContain(chat.id)

      const ownedRes = await fetch('http://localhost/internal/owned-chats', {
        unix: socketPath,
      } as RequestInit & { unix: string })
      expect(ownedRes.status).toBe(200)
      expect(await ownedRes.json()).toEqual({
        generationId: 'gen-d1',
        draining: false,
        ownedChatIds: [chat.id],
      })

      const drainRes = await fetch('http://localhost/internal/drain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ graceMs: 80, pollMs: 30 }),
        unix: socketPath,
      } as RequestInit & { unix: string })
      expect(drainRes.status).toBe(200)
      const drainBody = (await drainRes.json()) as {
        ok: boolean
        draining: boolean
        drained: boolean
        ownedChatIds: string[]
      }
      expect(drainBody.ok).toBe(true)
      expect(drainBody.draining).toBe(true)
      expect(drainBody.drained).toBe(false)
      expect(drainBody.ownedChatIds).toEqual([chat.id])

      const manifestDraining = readGenerationManifest(generationsPath)
      expect(manifestDraining?.generations[0]?.status).toBe('draining')

      await fs.writeFile(flagPath, 'go', 'utf8')
      expect(await waitFor(() => drainedTriggered === 1, 4000)).toBe(true)

      await daemon.stop()
      const manifestAfterStop = readGenerationManifest(generationsPath)
      expect(manifestAfterStop?.generations).toEqual([])
      expect(manifestAfterStop?.primaryId).toBeNull()
    } finally {
      await fs.writeFile(flagPath, 'go', 'utf8').catch(() => {})
      await daemon.stop()
      db.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('7. multi-generation proxy routes owned chats to draining and others to primary, with legacy fallback', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-proxy-route-'))
    const fallbackSock = path.join(tmpDir, 'acp.sock')
    const primarySock = path.join(tmpDir, 'gen-new.sock')
    const drainingSock = path.join(tmpDir, 'gen-old.sock')
    const generationsPath = path.join(tmpDir, 'acp-generations.json')

    const hits: string[] = []
    const sFallback = startMockUnixServer(fallbackSock, (req) => {
      hits.push(`fallback:${new URL(req.url).pathname}`)
      return Response.json({ target: 'fallback' })
    })
    const sPrimary = startMockUnixServer(primarySock, (req) => {
      hits.push(`primary:${new URL(req.url).pathname}`)
      return Response.json({ target: 'primary' })
    })
    const sDraining = startMockUnixServer(drainingSock, (req) => {
      hits.push(`draining:${new URL(req.url).pathname}`)
      return Response.json({ target: 'draining' })
    })

    try {
      const app = createAcpProxyRoutes({
        socketPath: fallbackSock,
        generationsPath,
        resolveSystemUser: (u) => u ?? null,
      })

      // Without manifest file, routes fall back to socketPath.
      const rFallback = await app.request('http://localhost/chats/chat-old?systemUser=alice')
      expect(rFallback.status).toBe(200)
      expect(await rFallback.json()).toEqual({ target: 'fallback' })

      // Register draining (owning chat-old) + primary (gen-new).
      registerGeneration(
        generationsPath,
        {
          id: 'gen-old',
          socketPath: drainingSock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'draining',
          ownedChatIds: ['chat-old'],
        },
        { setPrimary: false }
      )
      registerGeneration(
        generationsPath,
        {
          id: 'gen-new',
          socketPath: primarySock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )

      const rOld = await app.request('http://localhost/chats/chat-old/messages?systemUser=alice', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: 'alice', text: 'hi' }),
      })
      expect(rOld.status).toBe(200)
      expect(await rOld.json()).toEqual({ target: 'draining' })

      const rNew = await app.request('http://localhost/chats/chat-new?systemUser=alice')
      expect(rNew.status).toBe(200)
      expect(await rNew.json()).toEqual({ target: 'primary' })

      const rAgents = await app.request('http://localhost/acp/agents?systemUser=alice')
      expect(rAgents.status).toBe(200)
      expect(await rAgents.json()).toEqual({ target: 'primary' })

      expect(hits).toEqual([
        'fallback:/api/chats/chat-old',
        'draining:/api/chats/chat-old/messages',
        'primary:/api/chats/chat-new',
        'primary:/api/acp/agents',
      ])
    } finally {
      await sFallback.stop(true)
      await sPrimary.stop(true)
      await sDraining.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('8. proxy GET /api/chats merges liveStatus and activeBackgroundTaskCount from draining owner', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-proxy-chats-'))
    const primarySock = path.join(tmpDir, 'gen-new.sock')
    const drainingSock = path.join(tmpDir, 'gen-old.sock')
    const generationsPath = path.join(tmpDir, 'acp-generations.json')

    const sPrimary = startMockUnixServer(primarySock, () =>
      Response.json({
        chats: [
          { id: 'chat-old', liveStatus: 'idle', activeBackgroundTaskCount: 0 },
          { id: 'chat-new', liveStatus: 'idle', activeBackgroundTaskCount: 0 },
        ],
      })
    )
    const sDraining = startMockUnixServer(drainingSock, () =>
      Response.json({
        chats: [
          { id: 'chat-old', liveStatus: 'working', activeBackgroundTaskCount: 2 },
          // Unowned chat on draining must NOT overwrite primary's chat-new status.
          { id: 'chat-new', liveStatus: 'working', activeBackgroundTaskCount: 9 },
        ],
      })
    )

    try {
      registerGeneration(
        generationsPath,
        {
          id: 'gen-old',
          socketPath: drainingSock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'draining',
          ownedChatIds: ['chat-old'],
        },
        { setPrimary: false }
      )
      registerGeneration(
        generationsPath,
        {
          id: 'gen-new',
          socketPath: primarySock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )

      const app = createAcpProxyRoutes({
        socketPath: primarySock,
        generationsPath,
        resolveSystemUser: (u) => u ?? null,
      })

      const res = await app.request('http://localhost/chats?systemUser=alice')
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        chats: Array<{ id: string; liveStatus: string; activeBackgroundTaskCount: number }>
      }
      expect(body.chats).toEqual([
        { id: 'chat-old', liveStatus: 'working', activeBackgroundTaskCount: 2 },
        { id: 'chat-new', liveStatus: 'idle', activeBackgroundTaskCount: 0 },
      ])
    } finally {
      await sPrimary.stop(true)
      await sDraining.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('9. proxy GET /api/acp/status aggregates activeTurns, backgroundTasks, chats, and generations summary', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-proxy-status-'))
    const primarySock = path.join(tmpDir, 'gen-new.sock')
    const drainingSock = path.join(tmpDir, 'gen-old.sock')
    const generationsPath = path.join(tmpDir, 'acp-generations.json')

    const sPrimary = startMockUnixServer(primarySock, () =>
      Response.json({
        activeTurns: 1,
        backgroundTasks: 1,
        ownedChatIds: ['chat-new'],
        chats: [{ chatId: 'chat-new', title: 'New Chat', agentId: 'claude', elapsedSeconds: 3 }],
      })
    )
    const sDraining = startMockUnixServer(drainingSock, () =>
      Response.json({
        activeTurns: 2,
        backgroundTasks: 3,
        ownedChatIds: ['chat-old-1', 'chat-old-2'],
        chats: [
          { chatId: 'chat-old-1', title: 'Old Chat 1', agentId: 'agy', elapsedSeconds: 12 },
          { chatId: 'chat-old-2', title: 'Old Chat 2', agentId: 'codex', elapsedSeconds: 20 },
        ],
      })
    )

    try {
      registerGeneration(
        generationsPath,
        {
          id: 'gen-old',
          socketPath: drainingSock,
          version: 'v1',
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'draining',
          ownedChatIds: ['chat-old-1', 'chat-old-2'],
        },
        { setPrimary: false }
      )
      registerGeneration(
        generationsPath,
        {
          id: 'gen-new',
          socketPath: primarySock,
          version: 'v2',
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )

      const app = createAcpProxyRoutes({
        socketPath: primarySock,
        generationsPath,
        resolveSystemUser: (u) => u ?? null,
      })

      const res = await app.request('http://localhost/acp/status?systemUser=alice')
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        activeTurns: number
        backgroundTasks: number
        chats: Array<{ chatId: string }>
        generations: Array<{
          id: string
          status: string
          version?: string
          activeTurns: number
          backgroundTasks: number
          ownedChatIds: string[]
        }>
      }
      expect(body.activeTurns).toBe(3)
      expect(body.backgroundTasks).toBe(4)
      expect(body.chats.map((c) => c.chatId)).toEqual(['chat-new', 'chat-old-1', 'chat-old-2'])
      expect(body.generations).toHaveLength(2)
      expect(body.generations.find((g) => g.id === 'gen-new')?.activeTurns).toBe(1)
      expect(body.generations.find((g) => g.id === 'gen-old')?.backgroundTasks).toBe(3)
    } finally {
      await sPrimary.stop(true)
      await sDraining.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('10. subscribeAcpDaemonNotifications subscribes across primary + draining and dynamically picks up manifest changes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-notify-'))
    const primarySock = path.join(tmpDir, 'gen-primary.sock')
    const drainingSock = path.join(tmpDir, 'gen-draining.sock')
    const extraSock = path.join(tmpDir, 'gen-extra.sock')
    const generationsPath = path.join(tmpDir, 'acp-generations.json')

    const makeSseServer = (sock: string) => {
      const controllers = new Set<ReadableStreamDefaultController<Uint8Array>>()
      const server = startMockUnixServer(sock, (req) => {
        if (new URL(req.url).pathname !== '/internal/notifications') {
          return new Response('nf', { status: 404 })
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.add(controller)
            req.signal.addEventListener(
              'abort',
              () => {
                controllers.delete(controller)
                try {
                  controller.close()
                } catch {}
              },
              { once: true }
            )
          },
        })
        return new Response(stream, {
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        })
      })
      const push = (payload: unknown) => {
        const frame = enc.encode(`data: ${JSON.stringify(payload)}\n\n`)
        for (const c of controllers) {
          c.enqueue(frame)
        }
      }
      return { server, push, subscriberCount: () => controllers.size }
    }

    const pSrv = makeSseServer(primarySock)
    const dSrv = makeSseServer(drainingSock)
    const eSrv = makeSseServer(extraSock)

    let unsub: (() => void) | null = null
    try {
      registerGeneration(
        generationsPath,
        {
          id: 'gen-draining',
          socketPath: drainingSock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'draining',
          ownedChatIds: ['chat-old'],
        },
        { setPrimary: false }
      )
      registerGeneration(
        generationsPath,
        {
          id: 'gen-primary',
          socketPath: primarySock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )

      const notifications: string[] = []
      const statuses: string[] = []
      unsub = subscribeAcpDaemonNotifications({
        socketPath: primarySock,
        generationsPath,
        reconcileMs: 40,
        onNotify: (n) => notifications.push(n.chatId),
        onChatStatusChange: (s) => statuses.push(`${s.chatId}:${s.liveStatus}`),
      })

      expect(await waitFor(() => pSrv.subscriberCount() === 1 && dSrv.subscriberCount() === 1, 3000)).toBe(true)

      pSrv.push({
        kind: 'completed',
        chatId: 'chat-new',
        systemUser: 'alice',
        slot: null,
        title: 't',
        body: 'b',
      })
      dSrv.push({
        eventType: 'status',
        chatId: 'chat-old',
        systemUser: 'alice',
        slot: null,
        liveStatus: 'idle',
      })

      expect(await waitFor(() => notifications.includes('chat-new') && statuses.includes('chat-old:idle'), 3000)).toBe(true)

      // Dynamically add a new primary generation and remove old draining generation.
      registerGeneration(
        generationsPath,
        {
          id: 'gen-extra',
          socketPath: extraSock,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          status: 'active',
        },
        { setPrimary: true }
      )
      unregisterGeneration(generationsPath, 'gen-draining')

      expect(await waitFor(() => eSrv.subscriberCount() === 1 && dSrv.subscriberCount() === 0, 3000)).toBe(true)
      eSrv.push({
        kind: 'completed',
        chatId: 'chat-extra',
        systemUser: 'alice',
        slot: null,
        title: 't2',
        body: 'b2',
      })
      expect(await waitFor(() => notifications.includes('chat-extra'), 3000)).toBe(true)
    } finally {
      unsub?.()
      await pSrv.server.stop(true)
      await dSrv.server.stop(true)
      await eSrv.server.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('11. rollout-acp helpers, --status, and --dry-run operate safely in isolated temp state without touching systemd', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-rollout-'))
    const legacySock = path.join(tmpDir, 'acp.sock')
    const releasesDir = path.join(tmpDir, 'acp-releases')
    const repoRoot = path.resolve(import.meta.dir, '../../..')

    try {
      const paths = resolveRolloutPaths({
        repoRoot,
        legacySocketPath: legacySock,
        releasesDir,
      })
      expect(paths.generationsPath).toBe(path.join(tmpDir, 'acp-generations.json'))

      const genId = createGenerationId(new Date('2026-12-30T03:04:05Z'))
      expect(genId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{6}$/)

      await fs.mkdir(path.join(releasesDir, 'keep-gen'), { recursive: true })
      await fs.mkdir(path.join(releasesDir, 'stale-gen'), { recursive: true })
      const removed = pruneUnusedReleases(releasesDir, [
        {
          id: 'keep-gen',
          socketPath: path.join(tmpDir, 'keep.sock'),
          startedAt: new Date().toISOString(),
          status: 'active',
          ownedChatIds: [],
        },
      ])
      expect(removed).toEqual(['stale-gen'])

      const bundlePath = buildFrozenDaemonBundle({
        repoRoot,
        releasesDir,
        generationId: 'build-test-gen',
      })
      const bundleStat = await fs.stat(bundlePath)
      expect(bundleStat.isFile()).toBe(true)
      expect(bundleStat.size).toBeGreaterThan(0)
      const releaseNodeModulesStat = await fs.lstat(path.join(path.dirname(bundlePath), 'node_modules'))
      expect(releaseNodeModulesStat.isSymbolicLink()).toBe(true)

      const dryRun = spawnSync(
        process.execPath,
        [path.join(repoRoot, 'scripts', 'rollout-acp.ts'), '--dry-run'],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            AGENTBOARD_ACP_SOCKET: legacySock,
            AGENTBOARD_ACP_GENERATIONS_FILE: paths.generationsPath,
          },
          encoding: 'utf8',
        }
      )
      expect(dryRun.status).toBe(0)
      expect(dryRun.stdout).toContain('[rollout-acp] Dry run:')
      expect(dryRun.stdout).toContain(tmpDir)

      const statusRun = spawnSync(
        process.execPath,
        [path.join(repoRoot, 'scripts', 'rollout-acp.ts'), '--status'],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            AGENTBOARD_ACP_SOCKET: legacySock,
            AGENTBOARD_ACP_GENERATIONS_FILE: paths.generationsPath,
          },
          encoding: 'utf8',
        }
      )
      expect(statusRun.status).toBe(0)
      expect(statusRun.stdout).toContain(paths.generationsPath)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('12. AGENTBOARD_ACP_GENERATION_SOCKET takes precedence over AGENTBOARD_ACP_SOCKET', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-gen-envsock-'))
    const legacySock = path.join(tmpDir, 'legacy.sock')
    const genSock = path.join(tmpDir, 'gen-override.sock')
    const generationsPath = path.join(tmpDir, 'acp-generations.json')
    const db = new SQLiteDatabase(':memory:')

    const prevSock = process.env.AGENTBOARD_ACP_SOCKET
    const prevGenSock = process.env.AGENTBOARD_ACP_GENERATION_SOCKET
    process.env.AGENTBOARD_ACP_SOCKET = legacySock
    process.env.AGENTBOARD_ACP_GENERATION_SOCKET = genSock

    let daemon: ReturnType<typeof startAcpDaemon> | null = null
    try {
      daemon = startAcpDaemon({
        sqlite: db,
        specs: [],
        generationId: 'gen-env-precedence',
        generationsPath,
      })
      expect(daemon.socketPath).toBe(genSock)
      const genStat = await fs.stat(genSock).catch(() => null)
      const legacyStat = await fs.stat(legacySock).catch(() => null)
      expect(genStat).not.toBeNull()
      expect(legacyStat).toBeNull()
    } finally {
      if (daemon) await daemon.stop()
      db.close()
      if (prevSock === undefined) delete process.env.AGENTBOARD_ACP_SOCKET
      else process.env.AGENTBOARD_ACP_SOCKET = prevSock
      if (prevGenSock === undefined) delete process.env.AGENTBOARD_ACP_GENERATION_SOCKET
      else process.env.AGENTBOARD_ACP_GENERATION_SOCKET = prevGenSock
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
