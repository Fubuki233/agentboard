/**
 * HTTP + SSE Unix-socket proxy from the main Agentboard web server to the
 * standalone ACP sidecar daemon (`agentboard-acp.service`).
 */
import { Hono, type Context } from 'hono'
import type { AcpDaemonEvent, AcpNotificationPayload } from './daemon'
import type { AcpChatStatusPayload } from './service'
import { logger } from '../logger'

const GZIP_MIN_BYTES = 2048

export interface AcpProxyDeps {
  socketPath: string
  resolveSystemUser: (requested?: string) => string | null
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

export function createAcpProxyRoutes(deps: AcpProxyDeps): Hono {
  const app = new Hono()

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
        unix: deps.socketPath,
      } as RequestInit & { unix: string })
    } catch (err) {
      clientSignal.removeEventListener('abort', abortUpstream)
      logger.warn('acp_proxy_unreachable', {
        path: incomingUrl.pathname,
        socketPath: deps.socketPath,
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

    const payloadBytes = new Uint8Array(await upstream.arrayBuffer())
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

export function subscribeAcpDaemonNotifications(options: {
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
      // Sidecar may be restarting; reconnect quietly below.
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
