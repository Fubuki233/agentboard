/**
 * HTTP + SSE Unix-socket proxy from the main Agentboard web server to the
 * standalone ACP sidecar daemon(s) (`agentboard-acp.service` and versioned
 * draining generations listed in `acp-generations.json`).
 */
import fs from 'node:fs'
import { Hono, type Context } from 'hono'
import type { AcpDaemonEvent, AcpNotificationPayload } from './daemon'
import {
  defaultGenerationsPath,
  listDrainingGenerations,
  listNotificationSockets,
  readGenerationManifest,
  resolveRouteForRequest,
  type AcpGenerationEntry,
  type AcpGenerationManifest,
} from './generations'
import type { AcpChatStatusPayload } from './service'
import { logger } from '../logger'

const GZIP_MIN_BYTES = 2048

export interface AcpProxyDeps {
  socketPath: string
  /** Optional path to `acp-generations.json` (defaults next to `socketPath`). */
  generationsPath?: string
  resolveSystemUser: (requested?: string) => string | null
}

function createManifestCache(manifestPath: string): () => AcpGenerationManifest | null {
  let lastMtimeMs: number | null = null
  let lastSize: number | null = null
  let cached: AcpGenerationManifest | null = null

  return () => {
    try {
      const stat = fs.statSync(manifestPath)
      if (lastMtimeMs === stat.mtimeMs && lastSize === stat.size) {
        return cached
      }
      lastMtimeMs = stat.mtimeMs
      lastSize = stat.size
      cached = readGenerationManifest(manifestPath)
      return cached
    } catch {
      lastMtimeMs = null
      lastSize = null
      cached = null
      return null
    }
  }
}

async function resolveProxySystemUser(
  c: Context,
  resolveSystemUser: (requested?: string) => string | null
): Promise<{ systemUser: string | null; rawBody: ArrayBuffer | null }> {
  const queryUser = c.req.query('systemUser')?.trim()
  const method = c.req.method.toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'DELETE'
  if (!hasBody) {
    return { systemUser: resolveSystemUser(queryUser || undefined), rawBody: null }
  }

  const rawBody = await c.req.arrayBuffer()
  let bodyUser: string | undefined
  const contentType = c.req.header('content-type') ?? ''
  if (rawBody.byteLength > 0 && contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(rawBody)) as { systemUser?: unknown }
      if (typeof parsed?.systemUser === 'string' && parsed.systemUser.trim()) {
        bodyUser = parsed.systemUser.trim()
      }
    } catch {
      // Let upstream return 400 Invalid JSON body if malformed.
    }
  }

  return {
    systemUser: resolveSystemUser(bodyUser || queryUser || undefined),
    rawBody,
  }
}

/**
 * Relays an upstream SSE body through a stream this process owns, instead of
 * handing the fetch body straight to Bun.serve. Bun 1.3.14 crashed and hung in
 * the native passthrough path (GC finalizing a proxied fetch body; client
 * disconnects mid-stream), so every chunk is read here and a browser disconnect
 * aborts the upstream request explicitly.
 */
export function relayEventStream(
  body: ReadableStream<Uint8Array> | null,
  abortUpstream: () => void
): ReadableStream<Uint8Array> {
  const reader = body?.getReader() ?? null
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    abortUpstream()
    reader?.cancel().catch(() => {})
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!reader || finished) {
        finish()
        controller.close()
        return
      }
      try {
        const { value, done } = await reader.read()
        if (done) {
          finish()
          controller.close()
          return
        }
        if (value && value.byteLength > 0) controller.enqueue(value)
      } catch {
        // Upstream reset (daemon restart, abort): end the browser stream cleanly;
        // the client reconnects and reconciles.
        finish()
        try {
          controller.close()
        } catch {
          // Already closed by a concurrent cancel.
        }
      }
    },
    cancel() {
      finish()
    },
  })
}

async function fetchJsonFromSocket<T>(
  socketPath: string,
  url: string,
  headers: Headers,
  timeoutMs = 2_500
): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      unix: socketPath,
    } as RequestInit & { unix: string })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function mergeDrainingChatStatuses(
  payloadBytes: Uint8Array<ArrayBuffer>,
  upstreamUrl: string,
  headers: Headers,
  draining: AcpGenerationEntry[]
): Promise<Uint8Array<ArrayBuffer>> {
  const relevant = draining.filter((g) => g.ownedChatIds.length > 0)
  if (relevant.length === 0) return payloadBytes

  let primaryBody: { chats?: Array<Record<string, unknown>> }
  try {
    primaryBody = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      chats?: Array<Record<string, unknown>>
    }
  } catch {
    return payloadBytes
  }
  if (!Array.isArray(primaryBody.chats) || primaryBody.chats.length === 0) {
    return payloadBytes
  }

  const overlays = new Map<
    string,
    { liveStatus: unknown; activeBackgroundTaskCount: unknown }
  >()

  await Promise.all(
    relevant.map(async (gen) => {
      const ownedSet = new Set(gen.ownedChatIds)
      const data = await fetchJsonFromSocket<{ chats?: Array<Record<string, unknown>> }>(
        gen.socketPath,
        upstreamUrl,
        headers
      )
      if (!data || !Array.isArray(data.chats)) return
      for (const chat of data.chats) {
        const id = typeof chat.id === 'string' ? chat.id : ''
        if (!id || !ownedSet.has(id)) continue
        overlays.set(id, {
          liveStatus: chat.liveStatus,
          activeBackgroundTaskCount: chat.activeBackgroundTaskCount,
        })
      }
    })
  )

  if (overlays.size === 0) return payloadBytes

  const mergedChats = primaryBody.chats.map((chat) => {
    const id = typeof chat.id === 'string' ? chat.id : ''
    const overlay = id ? overlays.get(id) : undefined
    if (!overlay) return chat
    return {
      ...chat,
      ...(overlay.liveStatus !== undefined ? { liveStatus: overlay.liveStatus } : {}),
      ...(overlay.activeBackgroundTaskCount !== undefined
        ? { activeBackgroundTaskCount: overlay.activeBackgroundTaskCount }
        : {}),
    }
  })

  return new Uint8Array(new TextEncoder().encode(JSON.stringify({ ...primaryBody, chats: mergedChats })))
}

interface AcpStatusBody {
  activeTurns?: number
  backgroundTasks?: number
  chats?: Array<{ chatId: string; title: string; agentId: string; elapsedSeconds: number }>
  draining?: boolean
  ownedChatIds?: string[]
}

async function mergeDrainingRuntimeStatus(
  payloadBytes: Uint8Array<ArrayBuffer>,
  upstreamUrl: string,
  headers: Headers,
  primaryGenId: string | null,
  manifest: AcpGenerationManifest | null,
  draining: AcpGenerationEntry[]
): Promise<Uint8Array<ArrayBuffer>> {
  if (!manifest || manifest.generations.length === 0) return payloadBytes

  let primaryBody: AcpStatusBody
  try {
    primaryBody = JSON.parse(new TextDecoder().decode(payloadBytes)) as AcpStatusBody
  } catch {
    return payloadBytes
  }

  let activeTurns = typeof primaryBody.activeTurns === 'number' ? primaryBody.activeTurns : 0
  let backgroundTasks =
    typeof primaryBody.backgroundTasks === 'number' ? primaryBody.backgroundTasks : 0
  const chats = Array.isArray(primaryBody.chats) ? [...primaryBody.chats] : []
  const seenChatIds = new Set(chats.map((c) => c.chatId))

  const primaryEntry = primaryGenId
    ? manifest.generations.find((g) => g.id === primaryGenId)
    : undefined
  const generationSummaries: Array<{
    id: string
    status: string
    version?: string
    pid?: number
    activeTurns: number
    backgroundTasks: number
    ownedChatIds: string[]
  }> = []

  if (primaryEntry) {
    generationSummaries.push({
      id: primaryEntry.id,
      status: primaryEntry.status,
      version: primaryEntry.version,
      pid: primaryEntry.pid,
      activeTurns,
      backgroundTasks,
      ownedChatIds: Array.isArray(primaryBody.ownedChatIds) ? primaryBody.ownedChatIds : [],
    })
  }

  const drainingResults = await Promise.all(
    draining.map(async (gen) => ({
      gen,
      status: await fetchJsonFromSocket<AcpStatusBody>(gen.socketPath, upstreamUrl, headers),
    }))
  )

  for (const { gen, status } of drainingResults) {
    const genTurns = typeof status?.activeTurns === 'number' ? status.activeTurns : 0
    const genTasks = typeof status?.backgroundTasks === 'number' ? status.backgroundTasks : 0
    activeTurns += genTurns
    backgroundTasks += genTasks
    if (Array.isArray(status?.chats)) {
      for (const chat of status.chats) {
        if (!seenChatIds.has(chat.chatId)) {
          seenChatIds.add(chat.chatId)
          chats.push(chat)
        }
      }
    }
    generationSummaries.push({
      id: gen.id,
      status: gen.status,
      version: gen.version,
      pid: gen.pid,
      activeTurns: genTurns,
      backgroundTasks: genTasks,
      ownedChatIds: Array.isArray(status?.ownedChatIds) ? status.ownedChatIds : gen.ownedChatIds,
    })
  }

  return new Uint8Array(
    new TextEncoder().encode(
      JSON.stringify({
        ...primaryBody,
        activeTurns,
        backgroundTasks,
        chats,
        generations: generationSummaries,
      })
    )
  )
}

export function createAcpProxyRoutes(deps: AcpProxyDeps): Hono {
  const app = new Hono()
  const manifestPath = deps.generationsPath ?? defaultGenerationsPath(deps.socketPath)
  const getManifest = createManifestCache(manifestPath)

  const forward = async (c: Context): Promise<Response> => {
    const { systemUser, rawBody } = await resolveProxySystemUser(c, deps.resolveSystemUser)
    if (!systemUser) {
      return c.json({ error: 'System user is not allowed.' }, 403)
    }

    const incomingUrl = new URL(c.req.url)
    const upstreamPath = incomingUrl.pathname.startsWith('/api/')
      ? incomingUrl.pathname
      : `/api${incomingUrl.pathname}`
    const upstreamUrl = new URL(`${upstreamPath}${incomingUrl.search}`, 'http://localhost')
    if (!upstreamUrl.searchParams.has('systemUser')) {
      upstreamUrl.searchParams.set('systemUser', systemUser)
    }

    const manifest = getManifest()
    const route = resolveRouteForRequest(manifest, deps.socketPath, upstreamPath)

    const headers = new Headers()
    const contentType = c.req.header('content-type')
    if (contentType) headers.set('content-type', contentType)
    const accept = c.req.header('accept')
    if (accept) headers.set('accept', accept)
    headers.set('accept-encoding', 'identity')
    headers.set('x-agentboard-system-user', systemUser)

    // The upstream request gets its own controller so a browser disconnect can be
    // relayed explicitly, both before and after the response headers arrive.
    const upstreamAbort = new AbortController()
    const clientSignal = c.req.raw.signal
    const abortUpstream = () => {
      if (!upstreamAbort.signal.aborted) upstreamAbort.abort()
    }
    if (clientSignal.aborted) abortUpstream()
    else clientSignal.addEventListener('abort', abortUpstream, { once: true })

    let upstream: Response
    try {
      upstream = await fetch(upstreamUrl.toString(), {
        method: c.req.method,
        headers,
        body: rawBody !== null ? rawBody : undefined,
        signal: upstreamAbort.signal,
        unix: route.socketPath,
      } as RequestInit & { unix: string })
    } catch (err) {
      clientSignal.removeEventListener('abort', abortUpstream)
      logger.warn('acp_proxy_unreachable', {
        path: incomingUrl.pathname,
        socketPath: route.socketPath,
        generationId: route.generationId,
        error: err instanceof Error ? err.message : String(err),
      })
      return c.json({ error: 'ACP 服务正在重启，请稍候重试。' }, 503)
    }

    const upstreamContentType = upstream.headers.get('content-type') ?? ''
    if (upstreamContentType.includes('text/event-stream')) {
      return new Response(relayEventStream(upstream.body, abortUpstream), {
        status: upstream.status,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      })
    }
    if (upstreamContentType.includes('application/x-ndjson')) {
      return new Response(relayEventStream(upstream.body, abortUpstream), {
        status: upstream.status,
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        },
      })
    }

    let payloadBytes: Uint8Array<ArrayBuffer> = new Uint8Array(await upstream.arrayBuffer())

    const method = c.req.method.toUpperCase()
    if (method === 'GET' && upstream.ok && upstreamContentType.includes('application/json')) {
      const draining = listDrainingGenerations(manifest)
      if (upstreamPath === '/api/chats' && draining.length > 0) {
        payloadBytes = await mergeDrainingChatStatuses(
          payloadBytes,
          upstreamUrl.toString(),
          headers,
          draining
        )
      } else if (upstreamPath === '/api/acp/status' && manifest) {
        payloadBytes = await mergeDrainingRuntimeStatus(
          payloadBytes,
          upstreamUrl.toString(),
          headers,
          route.generationId,
          manifest,
          draining
        )
      }
    }

    const outHeaders = new Headers()
    if (upstreamContentType) outHeaders.set('Content-Type', upstreamContentType)
    outHeaders.set('Vary', 'Accept-Encoding')

    const clientAcceptsGzip = /\bgzip\b/i.test(c.req.header('accept-encoding') ?? '')
    if (
      clientAcceptsGzip &&
      upstreamContentType.includes('application/json') &&
      payloadBytes.byteLength >= GZIP_MIN_BYTES
    ) {
      outHeaders.set('Content-Encoding', 'gzip')
      return new Response(Bun.gzipSync(payloadBytes), {
        status: upstream.status,
        headers: outHeaders,
      })
    }

    return new Response(payloadBytes, {
      status: upstream.status,
      headers: outHeaders,
    })
  }

  app.all('/acp/*', forward)
  app.all('/chats', forward)
  app.all('/chats/*', forward)

  return app
}

function subscribeSingleSocketNotifications(options: {
  socketPath: string
  onNotify: (payload: AcpNotificationPayload) => void
  onChatStatusChange?: (payload: AcpChatStatusPayload) => void
}): () => void {
  let stopped = false
  let activeAbort: AbortController | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null

  const connect = async () => {
    if (stopped) return
    const abort = new AbortController()
    activeAbort = abort
    try {
      const res = await fetch('http://localhost/internal/notifications', {
        signal: abort.signal,
        headers: { 'accept-encoding': 'identity' },
        unix: options.socketPath,
      } as RequestInit & { unix: string })

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`)
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (!stopped) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let splitIdx = buffer.indexOf('\n\n')
        while (splitIdx !== -1) {
          const frame = buffer.slice(0, splitIdx)
          buffer = buffer.slice(splitIdx + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (!raw) continue
            try {
              const parsed = JSON.parse(raw) as AcpDaemonEvent
              if ('eventType' in parsed && parsed.eventType === 'status') {
                options.onChatStatusChange?.(parsed)
              } else {
                options.onNotify(parsed as AcpNotificationPayload)
              }
            } catch {
              // Ignore malformed notification frames.
            }
          }
          splitIdx = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // Sidecar may be restarting or drained; reconnect quietly while subscribed.
    } finally {
      if (activeAbort === abort) activeAbort = null
      if (!stopped) {
        retryTimer = setTimeout(() => {
          void connect()
        }, 2000)
        if (typeof retryTimer.unref === 'function') retryTimer.unref()
      }
    }
  }

  void connect()

  return () => {
    stopped = true
    if (retryTimer) clearTimeout(retryTimer)
    activeAbort?.abort()
  }
}

export function subscribeAcpDaemonNotifications(options: {
  socketPath: string
  generationsPath?: string
  reconcileMs?: number
  onNotify: (payload: AcpNotificationPayload) => void
  onChatStatusChange?: (payload: AcpChatStatusPayload) => void
}): () => void {
  const manifestPath = options.generationsPath ?? defaultGenerationsPath(options.socketPath)
  const getManifest = createManifestCache(manifestPath)
  const active = new Map<string, () => void>()
  let stopped = false

  const reconcile = () => {
    if (stopped) return
    const wanted = new Set(listNotificationSockets(getManifest(), options.socketPath))
    for (const [sock, unsub] of Array.from(active.entries())) {
      if (!wanted.has(sock)) {
        active.delete(sock)
        unsub()
      }
    }
    for (const sock of wanted) {
      if (active.has(sock)) continue
      active.set(
        sock,
        subscribeSingleSocketNotifications({
          socketPath: sock,
          onNotify: options.onNotify,
          onChatStatusChange: options.onChatStatusChange,
        })
      )
    }
  }

  reconcile()
  const intervalMs =
    options.reconcileMs !== undefined && options.reconcileMs >= 20 ? options.reconcileMs : 1_500
  const reconcileTimer = setInterval(reconcile, intervalMs)
  if (typeof reconcileTimer.unref === 'function') reconcileTimer.unref()

  return () => {
    stopped = true
    clearInterval(reconcileTimer)
    for (const unsub of active.values()) {
      unsub()
    }
    active.clear()
  }
}
