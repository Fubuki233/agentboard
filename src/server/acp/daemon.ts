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
}

export interface RunningAcpDaemon {
  socketPath: string
  service: AcpChatService
  stop: () => Promise<void>
}

export function startAcpDaemon(options: AcpDaemonOptions = {}): RunningAcpDaemon {
  const socketPath =
    options.socketPath || process.env.AGENTBOARD_ACP_SOCKET?.trim() || DEFAULT_ACP_SOCKET_PATH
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
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA busy_timeout = 5000')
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

  app.get('/health', (c) => c.json({ ok: true, ...service.getRuntimeStatus() }))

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

  logger.info('acp_daemon_started', { socketPath })

  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    logger.info('acp_daemon_stopping', { socketPath })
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

  return { socketPath, service, stop }
}

if (import.meta.main) {
  const daemon = startAcpDaemon()
  const handleSignal = () => {
    void daemon.stop().finally(() => process.exit(0))
  }
  process.on('SIGINT', handleSignal)
  process.on('SIGTERM', handleSignal)
}
