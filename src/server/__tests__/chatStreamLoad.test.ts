import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import type { ChatMessage, ChatStreamLoadFrame } from '../../shared/acp'
import { createAcpProxyRoutes } from '../acp/proxy'
import { createAcpRoutes } from '../acp/routes'
import { AcpChatService } from '../acp/service'
import { AcpChatStore } from '../acp/store'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function seedMessages(store: AcpChatStore, chatId: string, count: number, largePayload = false): ChatMessage[] {
  const created: ChatMessage[] = []
  const bigOld = largePayload ? 'old-line\n'.repeat(240) : ''
  const bigNew = largePayload ? 'new-line\n'.repeat(240) : ''
  const bigOut = largePayload ? 'output-line\n'.repeat(90) : ''

  for (let i = 0; i < count; i += 1) {
    const isAssistant = i % 2 === 1
    const msg = store.appendMessage({
      chatId,
      role: isAssistant ? 'assistant' : 'user',
      content: `msg-${i}`,
      parts: isAssistant
        ? [
            { type: 'text', id: `t-${i}`, text: `reply-${i}` },
            ...(largePayload
              ? [
                  {
                    type: 'tool' as const,
                    id: `tool-${i}`,
                    title: `Edit file-${i}.ts`,
                    kind: 'edit',
                    status: 'completed' as const,
                    output: bigOut,
                    diffs: [
                      {
                        path: `src/mod-${i}.ts`,
                        oldText: bigOld,
                        newText: bigNew,
                      },
                    ],
                  },
                ]
              : []),
          ]
        : [{ type: 'text', id: `u-${i}`, text: `prompt-${i}` }],
    })
    created.push(msg)
  }
  return created
}

function createTestServer(db: SQLiteDatabase) {
  const store = new AcpChatStore(db)
  const service = new AcpChatService(db, {
    specs: [
      {
        id: 'agy',
        name: 'Antigravity',
        command: ['echo', 'acp'],
        idleMinutes: 10,
      },
    ],
  })
  const app = createAcpRoutes({
    chatService: service,
    resolveSystemUser: (requested) =>
      requested === 'alice' || requested === 'carol' ? requested : null,
    defaultCwd: () => '/tmp',
  })
  return { store, service, app }
}

async function readNdjsonFrames(res: Response): Promise<ChatStreamLoadFrame[]> {
  const text = await res.text()
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ChatStreamLoadFrame)
}

function waitFor(cond: () => boolean, ms = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now()
    const tick = () => {
      if (cond()) return resolve(true)
      if (Date.now() - start > ms) return resolve(false)
      setTimeout(tick, 10)
    }
    tick()
  })
}

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('stream-load-viewport backend', () => {
  test('AcpChatStore.listMessagesPage supports backward, strictly forward (afterId), and inclusive forward (fromId) pagination', () => {
    const db = new SQLiteDatabase(':memory:')
    const store = new AcpChatStore(db)
    const chat = store.createChat({
      systemUser: 'alice',
      agentId: 'agy',
      cwd: '/tmp',
    })
    const seeded = seedMessages(store, chat.id, 10)
    const ids = seeded.map((m) => m.id)

    const bottom = store.listMessagesPage(chat.id, { limit: 4 })
    expect(bottom.messages.map((m) => m.id)).toEqual(ids.slice(6, 10))
    expect(bottom.hasMore).toBe(true)
    expect(bottom.hasMoreNewer).toBe(false)
    expect(bottom.total).toBe(10)

    const older = store.listMessagesPage(chat.id, { beforeId: ids[6], limit: 3 })
    expect(older.messages.map((m) => m.id)).toEqual(ids.slice(3, 6))
    expect(older.hasMore).toBe(true)
    expect(older.hasMoreNewer).toBe(true)
    expect(older.total).toBe(10)

    const afterMid = store.listMessagesPage(chat.id, { afterId: ids[2], limit: 3 })
    expect(afterMid.messages.map((m) => m.id)).toEqual(ids.slice(3, 6))
    expect(afterMid.hasMore).toBe(true)
    expect(afterMid.hasMoreNewer).toBe(true)

    const afterNearEnd = store.listMessagesPage(chat.id, { afterId: ids[6], limit: 5 })
    expect(afterNearEnd.messages.map((m) => m.id)).toEqual(ids.slice(7, 10))
    expect(afterNearEnd.hasMore).toBe(true)
    expect(afterNearEnd.hasMoreNewer).toBe(false)

    const fromMid = store.listMessagesPage(chat.id, { fromId: ids[3], limit: 4 })
    expect(fromMid.messages.map((m) => m.id)).toEqual(ids.slice(3, 7))
    expect(fromMid.hasMore).toBe(true)
    expect(fromMid.hasMoreNewer).toBe(true)

    const fromStart = store.listMessagesPage(chat.id, { fromId: ids[0], limit: 4 })
    expect(fromStart.messages.map((m) => m.id)).toEqual(ids.slice(0, 4))
    expect(fromStart.hasMore).toBe(false)
    expect(fromStart.hasMoreNewer).toBe(true)

    expect(store.listMessagesPage(chat.id, { beforeId: 'missing', limit: 3 })).toEqual({
      messages: [],
      hasMore: false,
      hasMoreNewer: false,
      total: 10,
    })
    expect(store.listMessagesPage(chat.id, { afterId: 'missing', limit: 3 })).toEqual({
      messages: [],
      hasMore: false,
      hasMoreNewer: false,
      total: 10,
    })
    expect(store.listMessagesPage(chat.id, { fromId: 'missing', limit: 3 })).toEqual({
      messages: [],
      hasMore: false,
      hasMoreNewer: false,
      total: 10,
    })

    db.close()
  })

  test('GET /api/chats/:id/messages supports both ?before= and ?after= with hasMore and hasMoreNewer', async () => {
    const db = new SQLiteDatabase(':memory:')
    const { store, app } = createTestServer(db)
    const chat = store.createChat({ systemUser: 'alice', agentId: 'agy', cwd: '/tmp' })
    const ids = seedMessages(store, chat.id, 10).map((m) => m.id)

    const forbidden = await app.request(`/chats/${chat.id}/messages?systemUser=bob`)
    expect(forbidden.status).toBe(403)

    const missing = await app.request('/chats/unknown-chat/messages?systemUser=alice')
    expect(missing.status).toBe(404)

    const beforeRes = await app.request(
      `/chats/${chat.id}/messages?systemUser=alice&before=${ids[6]}&limit=3`
    )
    expect(beforeRes.status).toBe(200)
    const beforeJson = (await beforeRes.json()) as {
      messages: ChatMessage[]
      hasMore: boolean
      hasMoreNewer: boolean
      total: number
    }
    expect(beforeJson.messages.map((m) => m.id)).toEqual(ids.slice(3, 6))
    expect(beforeJson.hasMore).toBe(true)
    expect(beforeJson.hasMoreNewer).toBe(true)
    expect(beforeJson.total).toBe(10)

    const afterMidRes = await app.request(
      `/chats/${chat.id}/messages?systemUser=alice&after=${ids[4]}&limit=3`
    )
    expect(afterMidRes.status).toBe(200)
    const afterMidJson = (await afterMidRes.json()) as typeof beforeJson
    expect(afterMidJson.messages.map((m) => m.id)).toEqual(ids.slice(5, 8))
    expect(afterMidJson.hasMore).toBe(true)
    expect(afterMidJson.hasMoreNewer).toBe(true)

    const afterTailRes = await app.request(
      `/chats/${chat.id}/messages?systemUser=alice&after=${ids[7]}&limit=5`
    )
    expect(afterTailRes.status).toBe(200)
    const afterTailJson = (await afterTailRes.json()) as typeof beforeJson
    expect(afterTailJson.messages.map((m) => m.id)).toEqual(ids.slice(8, 10))
    expect(afterTailJson.hasMore).toBe(true)
    expect(afterTailJson.hasMoreNewer).toBe(false)

    db.close()
  })

  test('GET /api/chats/:id/stream-load enforces auth and streams reverse NDJSON chunks starting with newest firstChunk', async () => {
    const db = new SQLiteDatabase(':memory:')
    const { store, app } = createTestServer(db)
    const aliceChat = store.createChat({ systemUser: 'alice', agentId: 'agy', cwd: '/tmp' })
    const carolChat = store.createChat({ systemUser: 'carol', agentId: 'agy', cwd: '/tmp' })
    const ids = seedMessages(store, aliceChat.id, 15).map((m) => m.id)

    expect((await app.request(`/chats/${aliceChat.id}/stream-load?systemUser=bob`)).status).toBe(403)
    expect((await app.request('/chats/no-such-chat/stream-load?systemUser=alice')).status).toBe(404)
    expect((await app.request(`/chats/${carolChat.id}/stream-load?systemUser=alice`)).status).toBe(404)

    const res = await app.request(
      `/chats/${aliceChat.id}/stream-load?systemUser=alice&order=reverse&limit=10&firstChunk=3&chunkSize=4`
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/x-ndjson')
    expect(res.headers.get('x-accel-buffering')).toBe('no')

    const frames = await readNdjsonFrames(res)
    expect(frames[0]?.type).toBe('meta')
    if (frames[0]?.type === 'meta') {
      expect(frames[0].order).toBe('reverse')
      expect(frames[0].anchorMessageId).toBeNull()
      expect(frames[0].chat.hasMoreNewerMessages).toBe(false)
    }

    const chunks = frames.filter(
      (f): f is Extract<ChatStreamLoadFrame, { type: 'chunk' }> => f.type === 'chunk'
    )
    expect(chunks.length).toBe(3)
    expect(chunks[0]!.direction).toBe('reverse')
    expect(chunks[0]!.messages.map((m) => m.id)).toEqual(ids.slice(12, 15))
    expect(chunks[0]!.hasMoreNewerMessages).toBe(false)
    expect(chunks[1]!.messages.map((m) => m.id)).toEqual(ids.slice(8, 12))
    expect(chunks[2]!.messages.map((m) => m.id)).toEqual(ids.slice(5, 8))
    expect(chunks[2]!.hasMoreMessages).toBe(true)

    const last = frames[frames.length - 1]
    expect(last).toEqual({
      type: 'done',
      totalMessages: 15,
      hasMoreMessages: true,
      hasMoreNewerMessages: false,
    })

    db.close()
  })

  test('GET /api/chats/:id/stream-load streams forward NDJSON from anchor (with older context) and from after', async () => {
    const db = new SQLiteDatabase(':memory:')
    const { store, app } = createTestServer(db)
    const chat = store.createChat({ systemUser: 'alice', agentId: 'agy', cwd: '/tmp' })
    const ids = seedMessages(store, chat.id, 15).map((m) => m.id)

    const anchorRes = await app.request(
      `/chats/${chat.id}/stream-load?systemUser=alice&order=forward&anchor=${ids[5]}&limit=8&firstChunk=3&chunkSize=4`
    )
    expect(anchorRes.status).toBe(200)
    const anchorFrames = await readNdjsonFrames(anchorRes)
    expect(anchorFrames[0]?.type).toBe('meta')
    if (anchorFrames[0]?.type === 'meta') {
      expect(anchorFrames[0].order).toBe('forward')
      expect(anchorFrames[0].anchorMessageId).toBe(ids[5])
    }
    const anchorChunks = anchorFrames.filter(
      (f): f is Extract<ChatStreamLoadFrame, { type: 'chunk' }> => f.type === 'chunk'
    )
    expect(anchorChunks.length).toBe(3)
    expect(anchorChunks[0]!.direction).toBe('forward')
    expect(anchorChunks[0]!.messages.map((m) => m.id)).toEqual(ids.slice(5, 9))
    expect(anchorChunks[1]!.direction).toBe('forward')
    expect(anchorChunks[1]!.messages.map((m) => m.id)).toEqual(ids.slice(9, 13))
    expect(anchorChunks[1]!.hasMoreNewerMessages).toBe(true)
    expect(anchorChunks[2]!.direction).toBe('reverse')
    expect(anchorChunks[2]!.messages.map((m) => m.id)).toEqual(ids.slice(1, 5))

    const afterRes = await app.request(
      `/chats/${chat.id}/stream-load?systemUser=alice&order=forward&after=${ids[5]}&limit=6&firstChunk=3&chunkSize=4`
    )
    expect(afterRes.status).toBe(200)
    const afterFrames = await readNdjsonFrames(afterRes)
    const afterChunks = afterFrames.filter(
      (f): f is Extract<ChatStreamLoadFrame, { type: 'chunk' }> => f.type === 'chunk'
    )
    expect(afterChunks.length).toBe(2)
    expect(afterChunks[0]!.direction).toBe('forward')
    expect(afterChunks[0]!.messages.map((m) => m.id)).toEqual(ids.slice(6, 9))
    expect(afterChunks[1]!.direction).toBe('forward')
    expect(afterChunks[1]!.messages.map((m) => m.id)).toEqual(ids.slice(9, 12))
    expect(afterFrames[afterFrames.length - 1]).toEqual({
      type: 'done',
      totalMessages: 15,
      hasMoreMessages: true,
      hasMoreNewerMessages: true,
    })

    db.close()
  })

  test('200-message SQLite chat with large diff/tool payloads delivers chunk 0 in <100ms', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-stream-perf-'))
    tempDirs.push(tmpDir)
    const dbPath = path.join(tmpDir, 'perf.db')
    const db = new SQLiteDatabase(dbPath)
    const { store, app } = createTestServer(db)
    const chat = store.createChat({ systemUser: 'alice', agentId: 'agy', cwd: '/tmp' })
    const ids = seedMessages(store, chat.id, 200, true).map((m) => m.id)

    const startMs = performance.now()
    const res = await app.request(
      `/chats/${chat.id}/stream-load?systemUser=alice&order=reverse&limit=30&firstChunk=3&chunkSize=6`
    )
    expect(res.status).toBe(200)

    const reader = res.body!.getReader()
    let buffer = ''
    let firstChunkElapsedMs = -1
    const parsedFrames: ChatStreamLoadFrame[] = []

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (line) {
          const frame = JSON.parse(line) as ChatStreamLoadFrame
          parsedFrames.push(frame)
          if (frame.type === 'chunk' && firstChunkElapsedMs < 0) {
            firstChunkElapsedMs = performance.now() - startMs
          }
        }
        nl = buffer.indexOf('\n')
      }
    }

    console.info(`[perf] 200-msg SQLite large-payload chunk0 latency: ${firstChunkElapsedMs.toFixed(2)} ms`)
    expect(firstChunkElapsedMs).toBeGreaterThanOrEqual(0)
    expect(firstChunkElapsedMs).toBeLessThan(100)

    const firstChunk = parsedFrames.find(
      (f): f is Extract<ChatStreamLoadFrame, { type: 'chunk' }> => f.type === 'chunk'
    )
    expect(firstChunk?.messages.map((m) => m.id)).toEqual(ids.slice(197, 200))
    expect(parsedFrames[parsedFrames.length - 1]?.type).toBe('done')

    db.close()
  })

  test('proxy.ts relays application/x-ndjson without buffering and propagates client abort', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-ndjson-proxy-'))
    tempDirs.push(tmpDir)
    const socketPath = path.join(tmpDir, 'acp.sock')

    let releaseSecondChunk!: () => void
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve
    })
    let daemonAborted = false
    let holdOpen = true

    const serveOptions = {
      unix: socketPath,
      idleTimeout: 0,
      fetch(req: Request) {
        const url = new URL(req.url)
        if (url.pathname === '/api/chats/c1/stream-load') {
          req.signal.addEventListener('abort', () => {
            daemonAborted = true
          })
          const body = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ type: 'meta', order: 'reverse', chat: { id: 'c1' } })}\n`
                )
              )
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ type: 'chunk', direction: 'reverse', messages: [{ id: 'm3' }] })}\n`
                )
              )
              await secondChunkGate
              if (!holdOpen) return
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ type: 'chunk', direction: 'reverse', messages: [{ id: 'm2' }] })}\n`
                )
              )
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ type: 'done', totalMessages: 3, hasMoreMessages: false, hasMoreNewerMessages: false })}\n`
                )
              )
              controller.close()
            },
            cancel() {
              daemonAborted = true
            },
          })
          return new Response(body, {
            status: 200,
            headers: {
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'X-Accel-Buffering': 'no',
            },
          })
        }
        return new Response('not found', { status: 404 })
      },
    }
    const server = Bun.serve(serveOptions as unknown as Parameters<typeof Bun.serve>[0])

    try {
      const proxyApp = createAcpProxyRoutes({
        socketPath,
        resolveSystemUser: (requested) => requested ?? null,
      })

      const res = await proxyApp.request('http://localhost/chats/c1/stream-load?systemUser=alice')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('application/x-ndjson')
      expect(res.headers.get('x-accel-buffering')).toBe('no')

      const reader = res.body!.getReader()
      let receivedBeforeRelease = ''
      while (!receivedBeforeRelease.includes('"m3"')) {
        const { done, value } = await reader.read()
        if (done) break
        receivedBeforeRelease += decoder.decode(value, { stream: true })
      }
      // Must receive chunk 0 BEFORE upstream releases chunk 1 or closes the body.
      expect(receivedBeforeRelease).toContain('"meta"')
      expect(receivedBeforeRelease).toContain('"m3"')

      releaseSecondChunk()
      let tail = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        tail += decoder.decode(value, { stream: true })
      }
      expect(tail).toContain('"m2"')
      expect(tail).toContain('"done"')

      // Also verify client abort reaches upstream while stream is held open.
      holdOpen = false
      const ac = new AbortController()
      const abortRes = await proxyApp.request(
        'http://localhost/chats/c1/stream-load?systemUser=alice',
        { signal: ac.signal }
      )
      const abortReader = abortRes.body!.getReader()
      await abortReader.read()
      daemonAborted = false
      ac.abort()
      await abortReader.cancel().catch(() => {})
      expect(await waitFor(() => daemonAborted)).toBe(true)
    } finally {
      await server.stop(true)
    }
  })
})
