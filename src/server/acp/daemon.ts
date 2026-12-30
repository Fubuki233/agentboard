/**
 * Standalone ACP sidecar daemon (`agentboard-acp.service`).
 *
 * Keeps ACP agent subprocesses (`agy`, `claude-agent-acp`, `codex-acp`), active
 * streaming turns, and per-chat message queues alive in an independent process
 * listening on a private local Unix domain socket (`~/.agentboard/acp.sock`),
 * so restarting the main Agentboard web server never interrupts ongoing chats.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { Hono } from 'hono'
import { config } from '../config'
import { logger } from '../logger'
import {
  defaultGenerationsPath,
  registerGeneration,
  unregisterGeneration,
  updateGeneration,
} from './generations'
import { createAcpRoutes } from './routes'
import {
  AcpChatService,
  type AcpChatStatusPayload,
  type AcpNotifyCallback,
} from './service'
import type { AcpAgentSpec } from './registry'

export type AcpNotificationPayload = Parameters<AcpNotifyCallback>[0]
export type AcpDaemonEvent =
  | AcpNotificationPayload
  | (AcpChatStatusPayload & { eventType: 'status' })

export const DEFAULT_ACP_SOCKET_PATH = path.join(os.homedir(), '.agentboard', 'acp.sock')
// Chat SSE streams stay open through long silent turns (the heartbeat in routes.ts
// fires every 15s), so Bun's default 10s idle timeout must not cut them.
export const ACP_DAEMON_IDLE_TIMEOUT_SECONDS = 0
const DEFAULT_DB_PATH = path.join(os.homedir(), '.agentboard', 'agentboard.db')

export interface AcpDaemonOptions {
  socketPath?: string
  dbPath?: string
  sqlite?: SQLiteDatabase
  specs?: AcpAgentSpec[]
  defaultCwd?: (systemUser: string) => string
  /** Optional versioned generation ID; when set, registers in the generations manifest. */
  generationId?: string
  /** Manifest file path for multi-generation routing (defaults next to socketPath). */
  generationsPath?: string
  /** Frozen bundle path for this generation, if launched from a release snapshot. */
  bundlePath?: string
  /** Human/git version label of this generation. */
  version?: string
  /** Whether to immediately mark this generation as primary on startup (default true). */
  registerAsPrimary?: boolean
  /** Default idle grace window (ms) once all active turns/tasks finish while draining. */
  drainGraceMs?: number
  /** Invoked once draining finishes and no active turns/tasks/processes remain. */
  onDrained?: () => void
}

export interface RunningAcpDaemon {
  socketPath: string
  generationId: string | null
  generationsPath: string | null
  service: AcpChatService
  stop: () => Promise<void>
}

export function startAcpDaemon(options: AcpDaemonOptions = {}): RunningAcpDaemon {
  const socketPath =
    options.socketPath ||
    process.env.AGENTBOARD_ACP_GENERATION_SOCKET?.trim() ||
    process.env.AGENTBOARD_ACP_SOCKET?.trim() ||
    DEFAULT_ACP_SOCKET_PATH
  const generationId =
    options.generationId?.trim() || process.env.AGENTBOARD_ACP_GENERATION_ID?.trim() || null
  const generationsPath = generationId
    ? options.generationsPath?.trim() ||
      process.env.AGENTBOARD_ACP_GENERATIONS_FILE?.trim() ||
      defaultGenerationsPath(socketPath)
    : null
  const bundlePath =
    options.bundlePath?.trim() || process.env.AGENTBOARD_ACP_BUNDLE_PATH?.trim() || undefined
  const version =
    options.version?.trim() || process.env.AGENTBOARD_ACP_VERSION?.trim() || undefined
  const registerAsPrimary =
    options.registerAsPrimary ??
    (process.env.AGENTBOARD_ACP_REGISTER_PRIMARY?.trim().toLowerCase() !== 'false')
  const rawGrace = process.env.AGENTBOARD_ACP_DRAIN_GRACE_MS?.trim()
  const defaultDrainGraceMs =
    options.drainGraceMs ??
    (rawGrace && Number.isFinite(Number(rawGrace)) && Number(rawGrace) >= 0
      ? Number(rawGrace)
      : 15_000)
  fs.mkdirSync(path.dirname(socketPath), { recursive: true })
  if (fs.existsSync(socketPath)) {
    try {
      fs.unlinkSync(socketPath)
    } catch {
      // Ignore if already removed.
    }
  }

  const ownsDb = !options.sqlite
  let db: SQLiteDatabase
  if (options.sqlite) {
    db = options.sqlite
  } else {
    const dbPath = options.dbPath || process.env.AGENTBOARD_DB_PATH?.trim() || DEFAULT_DB_PATH
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    db = new SQLiteDatabase(dbPath)
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
  }

  const notifyListeners = new Set<(payload: AcpDaemonEvent) => void>()

  const dispatchDaemonEvent = (payload: AcpDaemonEvent) => {
    for (const listener of notifyListeners) {
      try {
        listener(payload)
      } catch {
        // Ignore broken subscriber.
      }
    }
  }

  const service = new AcpChatService(db, {
    specs: options.specs,
    onNotify: (payload) => dispatchDaemonEvent(payload),
    onChatStatusChange: (payload) =>
      dispatchDaemonEvent({ ...payload, eventType: 'status' }),
  })

  const app = new Hono()

  app.get('/health', (c) =>
    c.json({
      ok: true,
      generationId,
      version: version ?? null,
      pid: process.pid,
      ...service.getRuntimeStatus(),
    })
  )

  app.get('/internal/owned-chats', (c) =>
    c.json({
      generationId,
      draining: service.isDraining,
      ownedChatIds: service.getOwnedChatIds(),
    })
  )

  app.post('/internal/drain', async (c) => {
    let body: { graceMs?: unknown; pollMs?: unknown } = {}
    try {
      const parsed = (await c.req.json()) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') body = parsed
    } catch {
      // Optional JSON body
    }
    const graceMs =
      typeof body.graceMs === 'number' && Number.isFinite(body.graceMs) && body.graceMs >= 0
        ? body.graceMs
        : defaultDrainGraceMs
    const pollMs =
      typeof body.pollMs === 'number' && Number.isFinite(body.pollMs) && body.pollMs >= 20
        ? body.pollMs
        : undefined

    const drainingSince = new Date().toISOString()
    if (generationId && generationsPath) {
      updateGeneration(generationsPath, generationId, {
        status: 'draining',
        drainingSince,
        ownedChatIds: service.getOwnedChatIds(),
      })
    }

    const result = await service.startDrain({
      graceMs,
      pollMs,
      onOwnershipChange: (ownedChatIds) => {
        if (generationId && generationsPath) {
          updateGeneration(generationsPath, generationId, {
            status: 'draining',
            ownedChatIds,
          })
        }
      },
      onDrained: () => {
        options.onDrained?.()
      },
    })

    return c.json({
      ok: true,
      generationId,
      ...result,
    })
  })

  app.get('/internal/notifications', (c) => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false
        const safeClose = () => {
          if (closed) return
          closed = true
          try {
            controller.close()
          } catch {
            // Ignore double-close.
          }
        }
        const listener = (payload: AcpDaemonEvent) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          } catch {
            safeClose()
          }
        }
        notifyListeners.add(listener)

        const heartbeat = setInterval(() => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(': ping\n\n'))
          } catch {
            safeClose()
          }
        }, 20_000)

        c.req.raw.signal.addEventListener(
          'abort',
          () => {
            clearInterval(heartbeat)
            notifyListeners.delete(listener)
            safeClose()
          },
          { once: true }
        )
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    })
  })

  // Same-UID local Unix socket proxy passes verified systemUser via header or query/body.
  app.use('/api/*', async (c, next) => {
    const headerUser = c.req.header('x-agentboard-system-user')?.trim()
    if (headerUser) {
      c.set('verifiedSystemUser' as never, headerUser as never)
    }
    await next()
  })

  app.route(
    '/api',
    createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) => {
        const trimmed = requested?.trim()
        if (trimmed) return trimmed
        return config.localSystemUser
      },
      defaultCwd:
        options.defaultCwd ??
        ((systemUser) =>
          systemUser === config.localSystemUser
            ? process.cwd()
            : path.posix.join('/home', systemUser)),
    })
  )

  // Bun's typings omit idleTimeout for unix-socket servers, but the runtime honours it
  // (without it a silent SSE stream is reset after ~10s; per-request server.timeout()
  // does not help on unix sockets).
  const serveOptions = {
    unix: socketPath,
    fetch: app.fetch,
    idleTimeout: ACP_DAEMON_IDLE_TIMEOUT_SECONDS,
  }
  const server = Bun.serve(serveOptions as unknown as Parameters<typeof Bun.serve>[0])

  try {
    fs.chmodSync(socketPath, 0o600)
  } catch {
    // Ignore chmod failures on unusual filesystems.
  }

  if (generationId && generationsPath) {
    registerGeneration(
      generationsPath,
      {
        id: generationId,
        socketPath,
        bundlePath,
        version,
        pid: process.pid,
        startedAt: new Date().toISOString(),
        status: 'active',
        ownedChatIds: [],
      },
      { setPrimary: registerAsPrimary }
    )
  }

  logger.info('acp_daemon_started', { socketPath, generationId, version })

  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    logger.info('acp_daemon_stopping', { socketPath, generationId })
    if (generationId && generationsPath) {
      try {
        unregisterGeneration(generationsPath, generationId)
      } catch {
        // Ignore manifest cleanup error on shutdown.
      }
    }
    notifyListeners.clear()
    server.stop(true)
    await service.shutdown()
    if (ownsDb) {
      db.close()
    }
    try {
      if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
    } catch {
      // Ignore cleanup errors.
    }
  }

  return { socketPath, generationId, generationsPath, service, stop }
}

if (import.meta.main) {
  let daemonRef: RunningAcpDaemon | null = null
  const shutdownAndExit = () => {
    const active = daemonRef
    if (!active) {
      process.exit(0)
    }
    void active.stop().finally(() => process.exit(0))
  }
  daemonRef = startAcpDaemon({
    onDrained: () => {
      // Give the /internal/drain HTTP response a short tick to flush before exit.
      const timer = setTimeout(shutdownAndExit, 100)
      if (typeof timer.unref === 'function') timer.unref()
    },
  })
  process.on('SIGINT', shutdownAndExit)
  process.on('SIGTERM', shutdownAndExit)
}
