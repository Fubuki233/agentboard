import { describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAcpProxyRoutes, relayEventStream } from '../acp/proxy'

const enc = new TextEncoder()
const dec = new TextDecoder()

function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now()
    const tick = () => {
      if (cond()) return resolve(true)
      if (Date.now() - start > ms) return resolve(false)
      setTimeout(tick, 20)
    }
    tick()
  })
}

function sourceStream(chunks: string[], opts: { onCancel?: () => void; errorAfter?: boolean; hold?: boolean } = {}) {
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(enc.encode(chunks[i++]))
        return
      }
      if (opts.errorAfter) {
        controller.error(new Error('ECONNRESET'))
        return
      }
      if (opts.hold) return new Promise(() => {})
      controller.close()
    },
    cancel() {
      opts.onCancel?.()
    },
  })
}

describe('relayEventStream', () => {
  test('a: passes chunks through in order and closes when upstream ends', async () => {
    const out = relayEventStream(sourceStream(['data: 1\n\n', 'data: 2\n\n', 'data: 3\n\n']), () => {})
    const reader = out.getReader()
    const got: string[] = []
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      got.push(dec.decode(value))
    }
    expect(got.join('')).toBe('data: 1\n\ndata: 2\n\ndata: 3\n\n')
    expect(got).toEqual(['data: 1\n\n', 'data: 2\n\n', 'data: 3\n\n'])
  })

  test('b: consumer cancel calls abortUpstream and cancels the upstream body', async () => {
    let aborted = 0
    let cancelled = false
    const out = relayEventStream(
      sourceStream(['data: 1\n\n'], { hold: true, onCancel: () => (cancelled = true) }),
      () => {
        aborted++
      }
    )
    const reader = out.getReader()
    const first = await reader.read()
    expect(dec.decode(first.value)).toBe('data: 1\n\n')
    await reader.cancel()
    expect(await waitFor(() => cancelled, 2000)).toBe(true)
    expect(aborted).toBeGreaterThanOrEqual(1)
  })

  test('c: upstream read error closes the stream cleanly and calls abortUpstream', async () => {
    let aborted = 0
    const out = relayEventStream(sourceStream(['data: 1\n\n'], { errorAfter: true }), () => {
      aborted++
    })
    const reader = out.getReader()
    const got: string[] = []
    let threw = false
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        got.push(dec.decode(value))
      }
    } catch {
      threw = true
    }
    expect(threw).toBe(false)
    expect(got.join('')).toBe('data: 1\n\n')
    expect(aborted).toBeGreaterThanOrEqual(1)
  })

  test('d: null body closes immediately', async () => {
    const out = relayEventStream(null, () => {})
    const { done } = await out.getReader().read()
    expect(done).toBe(true)
  })

  test('e: client abort through the unix-socket proxy reaches the daemon', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-relay-'))
    const socketPath = path.join(tmpDir, 'fake.sock')
    let daemonSawCancel = false
    // Bun's typings omit idleTimeout for unix sockets; the runtime honours it.
    const serveOptions = {
      unix: socketPath,
      idleTimeout: 0,
      fetch(req: Request) {
        const url = new URL(req.url)
        if (url.pathname !== '/api/chats/x/stream') return new Response('nf', { status: 404 })
        req.signal.addEventListener('abort', () => {
          daemonSawCancel = true
        })
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode('data: 1\n\n'))
          },
          cancel() {
            daemonSawCancel = true
          },
        })
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
      },
    }
    const server = Bun.serve(serveOptions as unknown as Parameters<typeof Bun.serve>[0])
    try {
      const app = createAcpProxyRoutes({
        socketPath,
        resolveSystemUser: (requested) => requested ?? null,
      })
      const ac = new AbortController()
      const res = await app.request('http://localhost/chats/x/stream?systemUser=alice', {
        signal: ac.signal,
      })
      expect(res.status).toBe(200)
      const reader = res.body!.getReader()
      const first = await reader.read()
      expect(dec.decode(first.value).trim()).toBe('data: 1')
      expect(daemonSawCancel).toBe(false)
      ac.abort()
      reader.cancel().catch(() => {})
      expect(await waitFor(() => daemonSawCancel, 2000)).toBe(true)
    } finally {
      await server.stop(true)
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
