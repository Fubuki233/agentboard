import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { Session } from '@shared/types'
import { STAGED_DOWNLOAD_MIN_BYTES, type StagedDownloadStatus } from '@shared/stagedDownload'
import { registerFileManagerRoutes } from '../fileManager'
import {
  createOssStagingStore,
  type DownloadStagingStore,
  type StagedPutOptions,
  type UploadStagingStore,
} from '../uploadStaging'
import { StagedDownloads } from '../stagedDownloads'

const systemUser = 'zyh'
const MIN_SIZE = STAGED_DOWNLOAD_MIN_BYTES

class FakeDownloadStaging implements UploadStagingStore, DownloadStagingStore {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string; contentDisposition?: string }>()
  removed: string[] = []
  puts: { key: string; options?: StagedPutOptions }[] = []
  presignedGets: { key: string; expiresInSeconds: number; contentDisposition?: string }[] = []
  failPutAfterChunks: number | null = null

  presignPut(key: string): string {
    return `https://fake-oss.invalid/${key}?put=1`
  }

  async open() {
    return null
  }

  async put(key: string, stream: ReadableStream<Uint8Array>, options?: StagedPutOptions): Promise<void> {
    this.puts.push({ key, options })
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let loaded = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        loaded += value.byteLength
        options?.onProgress?.(loaded)
        if (this.failPutAfterChunks !== null && chunks.length >= this.failPutAfterChunks) {
          this.objects.set(key, {
            bytes: concatChunks(chunks, loaded),
            contentType: options?.contentType,
            contentDisposition: options?.contentDisposition,
          })
          throw new Error('Simulated OSS put failure')
        }
      }
      this.objects.set(key, {
        bytes: concatChunks(chunks, loaded),
        contentType: options?.contentType,
        contentDisposition: options?.contentDisposition,
      })
    } finally {
      reader.releaseLock()
    }
  }

  presignGet(key: string, expiresInSeconds: number, contentDisposition?: string): string {
    this.presignedGets.push({ key, expiresInSeconds, contentDisposition })
    return `https://fake-oss.invalid/${key}?sig=1`
  }

  async remove(key: string): Promise<void> {
    this.removed.push(key)
    this.objects.delete(key)
  }
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

let tempRoot = ''
let session: Session
let staging: FakeDownloadStaging
let app: Hono

function buildApp(store: UploadStagingStore | null | undefined): Hono {
  const instance = new Hono()
  registerFileManagerRoutes(instance, {
    getSession: (sessionId) => (sessionId === session.id ? session : undefined),
    getSessionSystemUser: (value) => value.systemUser || systemUser,
    getSshTarget: () => null,
    getSshOptions: () => [],
    staging: store,
  })
  return instance
}

function ticketRequest(a: Hono, targetPath: string, overrideSystemUser = systemUser) {
  return a.request('/api/files/download-ticket', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session.id, systemUser: overrideSystemUser, path: targetPath }),
  })
}

async function waitForStatus(a: Hono, ticket: string): Promise<StagedDownloadStatus> {
  for (let i = 0; i < 200; i++) {
    const response = await a.request(`/api/files/download-status?ticket=${encodeURIComponent(ticket)}`)
    expect(response.status).toBe(200)
    const status = await response.json() as StagedDownloadStatus
    if (status.state !== 'preparing') {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('download job did not finish')
}

async function waitUntilSettled(
  manager: StagedDownloads,
  ticket: string
): Promise<StagedDownloadStatus | null> {
  for (let i = 0; i < 200; i++) {
    const status = manager.status(ticket)
    if (!status || status.state !== 'preparing') {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return manager.status(ticket)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('staged download job did not settle')
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-staged-dl-'))
  session = {
    id: 'session-staged-dl',
    name: 'staged-dl',
    tmuxWindow: 'agentboard:1',
    projectPath: tempRoot,
    status: 'waiting',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'managed',
    systemUser,
  }
  staging = new FakeDownloadStaging()
  app = buildApp(staging)
})

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('staged download routes and manager', () => {
  test('D1: file below 5 MiB returns direct mode with zero OSS writes', async () => {
    const filePath = path.join(tempRoot, 'small.bin')
    await fs.writeFile(filePath, new Uint8Array(MIN_SIZE - 1).fill(3))

    const response = await ticketRequest(app, filePath)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ mode: 'direct' })
    expect(staging.puts).toEqual([])
    expect(staging.presignedGets).toEqual([])
  })

  test('D2: file >= 5 MiB stages to OSS with UTF-8 Content-Disposition and exact bytes', async () => {
    const fileName = '报告 (2026).bin'
    const filePath = path.join(tempRoot, fileName)
    const data = new Uint8Array(MIN_SIZE)
    for (let i = 0; i < data.length; i += 4096) data[i] = (i / 4096) & 0xff
    data[data.length - 1] = 0xab
    await fs.writeFile(filePath, data)

    const response = await ticketRequest(app, filePath)
    expect(response.status).toBe(201)
    const ticketPayload = await response.json() as { mode: string; ticket: string; name: string; size: number }
    expect(ticketPayload.mode).toBe('staged')
    expect(ticketPayload.name).toBe(fileName)
    expect(ticketPayload.size).toBe(MIN_SIZE)
    expect(ticketPayload.ticket).toBeTruthy()

    const status = await waitForStatus(app, ticketPayload.ticket)
    expect(status.state).toBe('ready')
    if (status.state !== 'ready') throw new Error('expected ready status')
    expect(status.name).toBe(fileName)

    expect(staging.puts).toHaveLength(1)
    const key = staging.puts[0].key
    expect(key.startsWith('agentboard-tmp/')).toBe(true)
    expect(key).not.toContain('报告')
    expect(status.url).toContain(key)

    const expectedUtf8 = `filename*=UTF-8''${encodeURIComponent(fileName)}`
    expect(staging.puts[0].options?.contentDisposition).toContain('attachment;')
    expect(staging.puts[0].options?.contentDisposition).toContain(expectedUtf8)
    expect(staging.presignedGets).toHaveLength(1)
    expect(staging.presignedGets[0].contentDisposition).toContain(expectedUtf8)

    const stored = staging.objects.get(key)
    expect(stored).toBeDefined()
    expect(stored!.bytes.byteLength).toBe(MIN_SIZE)
    expect(Buffer.from(stored!.bytes).equals(Buffer.from(data))).toBe(true)
  })

  test('D3: missing staging or upload-only store returns direct and /download still streams', async () => {
    const filePath = path.join(tempRoot, 'large.bin')
    const data = new Uint8Array(MIN_SIZE).fill(5)
    await fs.writeFile(filePath, data)

    const uploadOnlyStore: UploadStagingStore = {
      presignPut: (key) => `https://fake-oss.invalid/${key}`,
      open: async () => null,
      remove: async () => {},
    }

    for (const store of [undefined, null, uploadOnlyStore]) {
      const plain = buildApp(store)
      const ticketRes = await ticketRequest(plain, filePath)
      expect(ticketRes.status).toBe(200)
      expect(await ticketRes.json()).toEqual({ mode: 'direct' })
    }

    const params = new URLSearchParams({ sessionId: session.id, systemUser, path: filePath })
    const downloadRes = await buildApp(null).request(`/api/files/download?${params}`)
    expect(downloadRes.status).toBe(200)
    const downloaded = new Uint8Array(await downloadRes.arrayBuffer())
    expect(Buffer.from(downloaded).equals(Buffer.from(data))).toBe(true)
  })

  test('D4: invalid path requests return 404/403 with zero OSS writes and unknown ticket returns 404', async () => {
    await fs.mkdir(path.join(tempRoot, 'subdir'))

    const missing = await ticketRequest(app, path.join(tempRoot, 'missing.bin'))
    expect(missing.status).toBe(404)

    const directory = await ticketRequest(app, path.join(tempRoot, 'subdir'))
    expect(directory.status).toBe(404)

    const traversal = await ticketRequest(app, '../nonexistent-outside.bin')
    expect(traversal.status).toBe(404)

    const forbidden = await ticketRequest(app, path.join(tempRoot, 'subdir'), 'other-user')
    expect(forbidden.status).toBe(403)

    expect(staging.puts).toEqual([])
    expect(staging.presignedGets).toEqual([])

    const statusRes = await app.request('/api/files/download-status?ticket=unknown-ticket')
    expect(statusRes.status).toBe(404)
    expect(await statusRes.json()).toEqual({ error: 'not_found', message: 'Download expired' })
  })

  test('D5: mid-stream put error and truncated stream fail and remove partial OSS object', async () => {
    const filePath = path.join(tempRoot, 'fail.bin')
    await fs.writeFile(filePath, new Uint8Array(MIN_SIZE).fill(4))
    staging.failPutAfterChunks = 1

    const ticketRes = await ticketRequest(app, filePath)
    expect(ticketRes.status).toBe(201)
    const { ticket } = await ticketRes.json() as { ticket: string }

    const status = await waitForStatus(app, ticket)
    expect(status.state).toBe('failed')
    expect(staging.puts).toHaveLength(1)
    const key = staging.puts[0].key
    expect(staging.removed).toContain(key)
    expect(staging.objects.has(key)).toBe(false)

    // Truncated stream (bytes read < declared size) via StagedDownloads directly
    const directStore = new FakeDownloadStaging()
    const manager = new StagedDownloads(
      directStore,
      (error) => ({ error: 'invalid_request', message: error instanceof Error ? error.message : String(error) })
    )
    const started = manager.start(
      { name: 'short.bin', size: 100, contentDisposition: 'attachment; filename="short.bin"' },
      () => ({ stream: streamFromChunks([new Uint8Array(60).fill(1)]) })
    )
    const settled = await waitUntilSettled(manager, started.ticket)
    expect(settled?.state).toBe('failed')
    expect(directStore.removed).toEqual([directStore.puts[0].key])
    expect(directStore.objects.size).toBe(0)
  })

  test('D5: ready ticket expires after 1h and removes OSS object; preparing stays; failed expires after 10m', async () => {
    let clock = 1_000_000
    const store = new FakeDownloadStaging()
    const manager = new StagedDownloads(
      store,
      (error) => ({ error: 'internal_error', message: error instanceof Error ? error.message : String(error) }),
      () => clock
    )

    // 1. Ready ticket expires after 3600_000 ms
    const readyJob = manager.start(
      { name: 'ok.bin', size: 10, contentDisposition: 'attachment; filename="ok.bin"' },
      () => ({ stream: streamFromChunks([new Uint8Array(10).fill(7)]) })
    )
    const readyStatus = await waitUntilSettled(manager, readyJob.ticket)
    expect(readyStatus?.state).toBe('ready')
    const readyKey = store.puts[0].key

    clock += 3_600_000
    expect(manager.status(readyJob.ticket)?.state).toBe('ready')
    expect(store.removed).toEqual([])

    clock += 1
    expect(manager.status(readyJob.ticket)).toBeNull()
    expect(store.removed).toEqual([readyKey])

    // 2. Preparing ticket is never pruned even past 1h
    let releasePrep!: () => void
    const prepGate = new Promise<void>((resolve) => { releasePrep = resolve })
    const prepJob = manager.start(
      { name: 'prep.bin', size: 10, contentDisposition: 'attachment; filename="prep.bin"' },
      () => ({
        stream: new ReadableStream<Uint8Array>({
          async pull(controller) {
            await prepGate
            controller.enqueue(new Uint8Array(10).fill(8))
            controller.close()
          },
        }),
      })
    )
    clock += 10_000_000
    expect(manager.status(prepJob.ticket)?.state).toBe('preparing')
    releasePrep()
    await waitUntilSettled(manager, prepJob.ticket)

    // 3. Failed ticket expires after 600_000 ms
    const failJob = manager.start(
      { name: 'bad.bin', size: 10, contentDisposition: 'attachment; filename="bad.bin"' },
      () => { throw new Error('boom') }
    )
    const failStatus = await waitUntilSettled(manager, failJob.ticket)
    expect(failStatus?.state).toBe('failed')

    clock += 600_000
    expect(manager.status(failJob.ticket)?.state).toBe('failed')
    clock += 1
    expect(manager.status(failJob.ticket)).toBeNull()
  })

  test('D6: StagedDownloads verify/abort handles remote success and failure cleanup', async () => {
    const store = new FakeDownloadStaging()
    const manager = new StagedDownloads(
      store,
      (error) => ({ error: 'internal_error', message: error instanceof Error ? error.message : String(error) })
    )

    let abortCalls = 0
    const failedJob = manager.start(
      { name: 'remote-fail.bin', size: 8, contentDisposition: 'attachment; filename="remote-fail.bin"' },
      () => ({
        stream: streamFromChunks([new Uint8Array(8).fill(1)]),
        verify: async () => { throw new Error('ssh exited with status 1') },
        abort: () => { abortCalls += 1 },
      })
    )
    const failStatus = await waitUntilSettled(manager, failedJob.ticket)
    expect(failStatus).toEqual({
      state: 'failed',
      error: 'internal_error',
      message: 'ssh exited with status 1',
    })
    expect(abortCalls).toBe(1)
    expect(store.removed).toEqual([store.puts[0].key])
    expect(store.objects.has(store.puts[0].key)).toBe(false)

    let okAbortCalls = 0
    const okJob = manager.start(
      { name: 'remote-ok.bin', size: 8, contentDisposition: 'attachment; filename="remote-ok.bin"' },
      () => ({
        stream: streamFromChunks([new Uint8Array(8).fill(2)]),
        verify: async () => {},
        abort: () => { okAbortCalls += 1 },
      })
    )
    const okStatus = await waitUntilSettled(manager, okJob.ticket)
    expect(okStatus?.state).toBe('ready')
    expect(okAbortCalls).toBe(0)
    expect(store.objects.has(store.puts[1].key)).toBe(true)
  })
})

describe('createOssStagingStore against mock S3', () => {
  test('D8: put uploads single-part and multipart with content-disposition, progress, and deletes on error', async () => {
    const requests: { method: string; path: string; search: string; contentDisposition: string | null }[] = []
    const stored = new Map<string, Uint8Array>()
    const multipart = new Map<string, { parts: Map<number, Uint8Array>; contentDisposition: string | null }>()
    const deleted: string[] = []

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const u = new URL(req.url)
        const key = u.pathname.replace(/^\/+/, '')
        const cd = req.headers.get('content-disposition')
        requests.push({ method: req.method, path: key, search: u.search, contentDisposition: cd })

        if (req.method === 'POST' && u.searchParams.has('uploads')) {
          multipart.set('upload-1', { parts: new Map(), contentDisposition: cd })
          return new Response('<InitiateMultipartUploadResult><UploadId>upload-1</UploadId></InitiateMultipartUploadResult>', { status: 200 })
        }
        if (req.method === 'PUT' && u.searchParams.has('uploadId')) {
          const uploadId = u.searchParams.get('uploadId')!
          const partNumber = Number(u.searchParams.get('partNumber'))
          const body = new Uint8Array(await req.arrayBuffer())
          multipart.get(uploadId)?.parts.set(partNumber, body)
          return new Response(null, { status: 200, headers: { ETag: `"etag-${partNumber}"` } })
        }
        if (req.method === 'POST' && u.searchParams.has('uploadId')) {
          const uploadId = u.searchParams.get('uploadId')!
          const entry = multipart.get(uploadId)!
          const ordered = [...entry.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes)
          const total = ordered.reduce((sum, b) => sum + b.byteLength, 0)
          stored.set(key, concatChunks(ordered, total))
          return new Response(`<CompleteMultipartUploadResult><Location>http://127.0.0.1/${key}</Location></CompleteMultipartUploadResult>`, { status: 200 })
        }
        if (req.method === 'PUT') {
          stored.set(key, new Uint8Array(await req.arrayBuffer()))
          return new Response(null, { status: 200, headers: { ETag: '"single"' } })
        }
        if (req.method === 'DELETE') {
          deleted.push(key)
          stored.delete(key)
          return new Response(null, { status: 204 })
        }
        return new Response('not implemented', { status: 500 })
      },
    })

    try {
      const store = createOssStagingStore({
        AGENTBOARD_OSS_ENDPOINT: `http://127.0.0.1:${server.port}`,
        AGENTBOARD_OSS_REGION: 'cn-hangzhou',
        AGENTBOARD_OSS_BUCKET: '127',
        AGENTBOARD_OSS_ACCESS_KEY_ID: 'test-ak',
        AGENTBOARD_OSS_ACCESS_KEY_SECRET: 'test-sk',
      }) as DownloadStagingStore

      // 1. Single-part (< 5 MiB)
      const smallBytes = new Uint8Array(1024).fill(0x2a)
      const smallProgress: number[] = []
      await store.put('agentboard-tmp/small', streamFromChunks([smallBytes]), {
        contentType: 'application/octet-stream',
        contentDisposition: 'attachment; filename="small.bin"',
        onProgress: (loaded) => smallProgress.push(loaded),
      })
      expect(smallProgress[smallProgress.length - 1]).toBe(1024)
      expect(Buffer.from(stored.get('agentboard-tmp/small')!).equals(Buffer.from(smallBytes))).toBe(true)
      expect(requests[0]).toMatchObject({
        method: 'PUT',
        path: 'agentboard-tmp/small',
        contentDisposition: 'attachment; filename="small.bin"',
      })

      // 2. Multipart (>= 5 MiB)
      const bigSize = 5 * 1024 * 1024 + 128
      const bigBytes = new Uint8Array(bigSize)
      bigBytes[0] = 0x11
      bigBytes[5 * 1024 * 1024] = 0x22
      bigBytes[bigSize - 1] = 0x33
      const bigProgress: number[] = []
      await store.put(
        'agentboard-tmp/big',
        streamFromChunks([bigBytes.slice(0, 3 * 1024 * 1024), bigBytes.slice(3 * 1024 * 1024)]),
        {
          contentType: 'application/octet-stream',
          contentDisposition: 'attachment; filename="big.bin"',
          onProgress: (loaded) => bigProgress.push(loaded),
        }
      )
      expect(bigProgress.length).toBeGreaterThanOrEqual(1)
      expect(bigProgress[bigProgress.length - 1]).toBe(bigSize)
      expect(Buffer.from(stored.get('agentboard-tmp/big')!).equals(Buffer.from(bigBytes))).toBe(true)
      expect(requests.some((r) => r.method === 'POST' && r.search.includes('uploads') && r.contentDisposition === 'attachment; filename="big.bin"')).toBe(true)
      expect(requests.some((r) => r.method === 'PUT' && r.search.includes('partNumber=1'))).toBe(true)

      // 3. Stream error deletes key
      let sent = false
      const failingStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true
            controller.enqueue(new Uint8Array(256).fill(1))
            return
          }
          controller.error(new Error('stream aborted'))
        },
      })
      await expect(
        store.put('agentboard-tmp/broken', failingStream, {
          contentDisposition: 'attachment; filename="broken.bin"',
        })
      ).rejects.toThrow('stream aborted')
      expect(deleted).toContain('agentboard-tmp/broken')
    } finally {
      server.stop(true)
    }
  })

  test('D8: presignGet returns virtual-hosted AWS4-HMAC-SHA256 URL with response-content-disposition', () => {
    const store = createOssStagingStore({
      AGENTBOARD_OSS_ENDPOINT: 'https://oss-cn-hangzhou.aliyuncs.com',
      AGENTBOARD_OSS_REGION: 'cn-hangzhou',
      AGENTBOARD_OSS_BUCKET: 'agentboard-test',
      AGENTBOARD_OSS_ACCESS_KEY_ID: 'test-ak',
      AGENTBOARD_OSS_ACCESS_KEY_SECRET: 'test-sk',
    }) as DownloadStagingStore

    const signed = store.presignGet(
      'agentboard-tmp/object-1',
      3600,
      'attachment; filename="report.pdf"; filename*=UTF-8\'\'report.pdf'
    )
    const parsed = new URL(signed)
    expect(parsed.origin).toBe('https://agentboard-test.oss-cn-hangzhou.aliyuncs.com')
    expect(parsed.pathname).toBe('/agentboard-tmp/object-1')
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('3600')
    expect(parsed.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="report.pdf"; filename*=UTF-8\'\'report.pdf'
    )
  })
})
