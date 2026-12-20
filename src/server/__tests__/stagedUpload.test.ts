import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { Session } from '@shared/types'
import { STAGED_UPLOAD_MIN_BYTES, type StagedUploadStatus } from '@shared/stagedUpload'
import { registerFileManagerRoutes } from '../fileManager'
import type { UploadStagingStore } from '../uploadStaging'

const systemUser = 'zyh'
const SIZE = STAGED_UPLOAD_MIN_BYTES

class FakeStaging implements UploadStagingStore {
  objects = new Map<string, Uint8Array>()
  removed: string[] = []
  presigned: string[] = []
  presignPut(key: string): string {
    this.presigned.push(key)
    return `https://fake-oss.invalid/${key}?sig=1`
  }
  async open(key: string) {
    const data = this.objects.get(key)
    if (!data) return null
    return {
      size: data.byteLength,
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(data)
          controller.close()
        },
      }),
    }
  }
  async remove(key: string) {
    this.removed.push(key)
    this.objects.delete(key)
  }
}

let tempRoot = ''
let session: Session
let staging: FakeStaging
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

function post(a: Hono, url: string, body: unknown) {
  return a.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function ticketRequest(a: Hono, name: string, size = SIZE) {
  return post(a, '/api/files/upload-ticket', { sessionId: session.id, systemUser, path: tempRoot, name, size })
}

async function getStatus(ticket: string): Promise<StagedUploadStatus> {
  const response = await app.request(`/api/files/upload-status?ticket=${encodeURIComponent(ticket)}`)
  expect(response.status).toBe(200)
  return await response.json() as StagedUploadStatus
}

async function completeAndWait(ticket: string): Promise<StagedUploadStatus> {
  const response = await post(app, '/api/files/upload-complete', { ticket })
  expect(response.status).toBe(202)
  for (let i = 0; i < 200; i++) {
    const status = await getStatus(ticket)
    if (status.state !== 'receiving') {
      // Object removal runs in the job's finally, after the status turns terminal.
      await new Promise((resolve) => setTimeout(resolve, 20))
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('upload job did not finish')
}

async function issue(name: string): Promise<{ ticket: string; key: string }> {
  const response = await ticketRequest(app, name)
  expect(response.status).toBe(201)
  const payload = await response.json() as { mode: string; ticket: string; url: string }
  expect(payload.mode).toBe('staged')
  const key = staging.presigned[staging.presigned.length - 1]
  expect(payload.url).toContain(key)
  return { ticket: payload.ticket, key }
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-staged-'))
  session = {
    id: 'session-staged',
    name: 'staged',
    tmuxWindow: 'agentboard:1',
    projectPath: tempRoot,
    status: 'waiting',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'managed',
    systemUser,
  }
  staging = new FakeStaging()
  app = buildApp(staging)
})

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('staged upload routes', () => {
  test('A2: ticket, complete and status land the file and remove the object', async () => {
    const { ticket, key } = await issue('big.bin')
    expect(key.startsWith('agentboard-tmp/')).toBe(true)
    const data = new Uint8Array(SIZE).fill(7)
    staging.objects.set(key, data)

    const status = await completeAndWait(ticket)
    expect(status).toEqual({ state: 'done', name: 'big.bin' })
    const written = await fs.readFile(path.join(tempRoot, 'big.bin'))
    expect(written.byteLength).toBe(SIZE)
    expect(written.equals(Buffer.from(data))).toBe(true)
    expect(staging.removed).toEqual([key])
    expect(staging.objects.has(key)).toBe(false)
  })

  test('A3: without staging the ticket answers direct and /upload still works', async () => {
    for (const store of [undefined, null]) {
      const plain = buildApp(store)
      const response = await ticketRequest(plain, 'big.bin')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ mode: 'direct' })
    }

    const params = new URLSearchParams({ sessionId: session.id, systemUser, path: tempRoot, name: 'direct.txt' })
    const upload = await buildApp(null).request(`/api/files/upload?${params}`, { method: 'POST', body: 'hello' })
    expect(upload.status).toBe(201)
    expect(await fs.readFile(path.join(tempRoot, 'direct.txt'), 'utf8')).toBe('hello')
  })

  test('A4: ticket for an existing destination is refused with 409', async () => {
    await fs.writeFile(path.join(tempRoot, 'taken.bin'), 'original')
    const response = await ticketRequest(app, 'taken.bin')
    expect(response.status).toBe(409)
    expect((await response.json() as { error: string }).error).toBe('conflict')
    expect(await fs.readFile(path.join(tempRoot, 'taken.bin'), 'utf8')).toBe('original')
  })

  test('A4: destination created after the ticket fails complete with conflict', async () => {
    const { ticket, key } = await issue('race.bin')
    staging.objects.set(key, new Uint8Array(SIZE).fill(1))
    await fs.writeFile(path.join(tempRoot, 'race.bin'), 'original')

    const status = await completeAndWait(ticket)
    expect(status.state).toBe('failed')
    if (status.state === 'failed') expect(status.error).toBe('conflict')
    expect(await fs.readFile(path.join(tempRoot, 'race.bin'), 'utf8')).toBe('original')
    expect(staging.removed).toEqual([key])
  })

  test.each([
    ['size mismatch', true],
    ['missing object', false],
  ])('A5: %s fails with invalid_request, no partial file, object removed', async (_label, present) => {
    const { ticket, key } = await issue('partial.bin')
    if (present) staging.objects.set(key, new Uint8Array(SIZE - 10).fill(2))

    const status = await completeAndWait(ticket)
    expect(status.state).toBe('failed')
    if (status.state === 'failed') {
      expect(status.error).toBe('invalid_request')
      expect(status.message).toBe('Upload was interrupted')
    }
    expect(await fs.readdir(tempRoot)).toEqual([])
    expect(staging.objects.has(key)).toBe(false)
    expect(staging.removed).toEqual([key])
  })

  test('A6: unknown ticket is 404 on complete and status', async () => {
    const complete = await post(app, '/api/files/upload-complete', { ticket: 'nope' })
    expect(complete.status).toBe(404)
    expect((await complete.json() as { error: string }).error).toBe('not_found')
    const status = await app.request('/api/files/upload-status?ticket=nope')
    expect(status.status).toBe(404)
    expect((await status.json() as { error: string }).error).toBe('not_found')
  })

  test('onConflict=rename allows a staged upload when the name is already taken and returns the renamed name', async () => {
    await fs.writeFile(path.join(tempRoot, 'taken.bin'), 'original')
    const response = await post(app, '/api/files/upload-ticket', {
      sessionId: session.id,
      systemUser,
      path: tempRoot,
      name: 'taken.bin',
      size: SIZE,
      onConflict: 'rename',
    })
    expect(response.status).toBe(201)
    const payload = await response.json() as { mode: string; ticket: string }
    expect(payload.mode).toBe('staged')
    const key = staging.presigned[staging.presigned.length - 1]!
    const data = new Uint8Array(SIZE).fill(9)
    staging.objects.set(key, data)

    const status = await completeAndWait(payload.ticket)
    expect(status).toEqual({ state: 'done', name: 'taken-2.bin' })
    expect(await fs.readFile(path.join(tempRoot, 'taken.bin'), 'utf8')).toBe('original')
    expect((await fs.readFile(path.join(tempRoot, 'taken-2.bin'))).equals(Buffer.from(data))).toBe(true)
  })
})
