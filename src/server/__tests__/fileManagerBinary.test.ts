import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { Session } from '@shared/types'
import { registerFileManagerRoutes } from '../fileManager'

const systemUser = 'zyh'
const MB = 1024 * 1024
let tempRoot = ''
let session: Session
let app: Hono

function query(pathValue?: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams({ sessionId: session.id, systemUser, ...extra })
  if (pathValue !== undefined) params.set('path', pathValue)
  return params.toString()
}

function renderUrl(filePath: string): string {
  const segments = filePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `/api/files/render/session=${encodeURIComponent(session.id)}/user=${encodeURIComponent(systemUser)}/${segments}`
}

beforeEach(async () => {
  tempRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-binary-')))
  session = {
    id: 'session-binary',
    name: 'binary',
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
})

describe('file manager binary, media, and Office routes', () => {
  test('GET /api/files/resolve returns X-Agentboard-File-Mtime-Ms header and preserves { path, name, type } JSON', async () => {
    const filePath = path.join(tempRoot, 'report.docx')
    await fs.writeFile(filePath, new Uint8Array([0x50, 0x4b, 0x03, 0x04]))
    const stats = await fs.stat(filePath)

    const response = await app.request(`/api/files/resolve?${query('report.docx')}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-agentboard-file-mtime-ms')).toBe(String(stats.mtimeMs))
    expect(await response.json()).toEqual({
      path: filePath,
      name: 'report.docx',
      type: 'file',
    })
  })

  test('GET /api/files/preview serves Office/extended formats with expected Content-Type, bytes, and 50 MB limit', async () => {
    const cases: Array<[string, string, number[]]> = [
      ['doc.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', [0x50, 0x4b, 1]],
      ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', [0x50, 0x4b, 2]],
      ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', [0x50, 0x4b, 3]],
      ['book.epub', 'application/epub+zip', [0x50, 0x4b, 4]],
      ['art.psd', 'image/vnd.adobe.photoshop', [0x38, 0x42, 0x50, 0x53]],
      ['map.xmind', 'application/vnd.xmind.workbook', [0x50, 0x4b, 5]],
      ['table.parquet', 'application/vnd.apache.parquet', [0x50, 0x41, 0x52, 0x31]],
      ['font.ttf', 'font/ttf', [0x00, 0x01, 0x00, 0x00]],
      ['photo.heic', 'image/heic', [0x00, 0x00, 0x00, 0x18]],
    ]

    for (const [name, expectedType, bytes] of cases) {
      const target = path.join(tempRoot, name)
      await fs.writeFile(target, new Uint8Array(bytes))

      const res = await app.request(`/api/files/preview?${query(target)}`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe(expectedType)
      expect(Array.from(await res.bytes())).toEqual(bytes)
    }

    // Office types allow up to 50 MB (bypassing the 20 MB non-Office binary limit).
    const bigOffice = path.join(tempRoot, 'large.docx')
    await fs.writeFile(bigOffice, '')
    await fs.truncate(bigOffice, 21 * MB)
    const bigOfficeRes = await app.request(`/api/files/preview?${query(bigOffice)}`)
    expect(bigOfficeRes.status).toBe(200)
    expect(bigOfficeRes.headers.get('content-length')).toBe(String(21 * MB))
    await bigOfficeRes.body?.cancel()

    const tooBigOffice = path.join(tempRoot, 'huge.xlsx')
    await fs.writeFile(tooBigOffice, '')
    await fs.truncate(tooBigOffice, 50 * MB + 1)
    expect((await app.request(`/api/files/preview?${query(tooBigOffice)}`)).status).toBe(413)

    const tooBigVideo = path.join(tempRoot, 'huge.mp4')
    await fs.writeFile(tooBigVideo, '')
    await fs.truncate(tooBigVideo, 21 * MB)
    expect((await app.request(`/api/files/preview?${query(tooBigVideo)}`)).status).toBe(413)

    expect((await app.request(`/api/files/preview?${query(path.join(tempRoot, 'missing.docx'))}`)).status).toBe(404)

    const unsupported = path.join(tempRoot, 'archive.zip')
    await fs.writeFile(unsupported, 'zip')
    expect((await app.request(`/api/files/preview?${query(unsupported)}`)).status).toBe(415)
  })

  test('GET /api/files/render supports .mp4, .mp3, .csv, .tsv Content-Type, Byte-Range 206, and mtime header', async () => {
    const mediaCases: Array<[string, string, string]> = [
      ['clip.mp4', 'video/mp4', '0123456789abcdef'],
      ['track.mp3', 'audio/mpeg', 'ID3-audio-payload'],
      ['data.csv', 'text/csv; charset=utf-8', 'a,b\n1,2\n'],
      ['data.tsv', 'text/tab-separated-values; charset=utf-8', 'a\tb\n1\t2\n'],
    ]

    for (const [name, expectedType, content] of mediaCases) {
      const target = path.join(tempRoot, name)
      await fs.writeFile(target, content)
      const stats = await fs.stat(target)

      const full = await app.request(renderUrl(target))
      expect(full.status).toBe(200)
      expect(full.headers.get('content-type')).toBe(expectedType)
      expect(full.headers.get('accept-ranges')).toBe('bytes')
      expect(full.headers.get('x-agentboard-file-mtime-ms')).toBe(String(stats.mtimeMs))
      expect(await full.text()).toBe(content)

      const partial = await app.request(renderUrl(target), { headers: { Range: 'bytes=2-5' } })
      expect(partial.status).toBe(206)
      expect(partial.headers.get('content-type')).toBe(expectedType)
      expect(partial.headers.get('content-range')).toBe(`bytes 2-5/${Buffer.byteLength(content)}`)
      expect(partial.headers.get('content-length')).toBe('4')
      expect(partial.headers.get('x-agentboard-file-mtime-ms')).toBe(String(stats.mtimeMs))
      expect(await partial.text()).toBe(content.slice(2, 6))
    }

    const outOfRange = await app.request(renderUrl(path.join(tempRoot, 'clip.mp4')), {
      headers: { Range: 'bytes=999-1005' },
    })
    expect(outOfRange.status).toBe(416)
  })

  test('PUT /api/files/binary writes bytes, enforces expectedMtimeMs 409 conflict and force=1, and rejects invalid targets', async () => {
    const docPath = path.join(tempRoot, 'sheet.xlsx')
    await fs.writeFile(docPath, new Uint8Array([1, 2, 3]))
    const initialStats = await fs.stat(docPath)

    // 1. Normal write updates disk content and mtime.
    const nextBytes = new Uint8Array([10, 20, 30, 40])
    const okRes = await app.request(
      `/api/files/binary?${query(docPath, { expectedMtimeMs: String(initialStats.mtimeMs) })}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: nextBytes,
      }
    )
    expect(okRes.status).toBe(200)
    const okPayload = (await okRes.json()) as { ok: boolean; path: string; mtimeMs: number; size: number }
    expect(okPayload.ok).toBe(true)
    expect(okPayload.path).toBe(docPath)
    expect(okPayload.size).toBe(4)
    expect(Array.from(await fs.readFile(docPath))).toEqual([10, 20, 30, 40])

    // 2. Optimistic concurrency conflict returns 409 with diskMtimeMs without overwriting.
    const staleMtime = okPayload.mtimeMs - 5000
    const conflictRes = await app.request(
      `/api/files/binary?${query(docPath, { expectedMtimeMs: String(staleMtime) })}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array([99]),
      }
    )
    expect(conflictRes.status).toBe(409)
    const conflictPayload = (await conflictRes.json()) as { error: string; diskMtimeMs: number }
    expect(conflictPayload.error).toBe('conflict')
    expect(Math.abs(conflictPayload.diskMtimeMs - okPayload.mtimeMs)).toBeLessThanOrEqual(1)
    expect(Array.from(await fs.readFile(docPath))).toEqual([10, 20, 30, 40])

    // 3. force=1 overwrites despite stale expectedMtimeMs.
    const forceRes = await app.request(
      `/api/files/binary?${query(docPath, { expectedMtimeMs: String(staleMtime), force: '1' })}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array([55, 66]),
      }
    )
    expect(forceRes.status).toBe(200)
    expect(Array.from(await fs.readFile(docPath))).toEqual([55, 66])

    // 4. Rejects path outside session root (403).
    const outsideDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-outside-')))
    try {
      const outsideFile = path.join(outsideDir, 'outside.xlsx')
      await fs.writeFile(outsideFile, new Uint8Array([1]))

      const escapeRes = await app.request(`/api/files/binary?${query('../outside.xlsx')}`, {
        method: 'PUT',
        body: new Uint8Array([2]),
      })
      expect(escapeRes.status).toBe(403)

      const siblingRes = await app.request(`/api/files/binary?${query(outsideFile)}`, {
        method: 'PUT',
        body: new Uint8Array([2]),
      })
      expect(siblingRes.status).toBe(403)
      expect(Array.from(await fs.readFile(outsideFile))).toEqual([1])
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true })
    }

    // 5. Rejects missing path (404) and directory path (404).
    const missingRes = await app.request(`/api/files/binary?${query(path.join(tempRoot, 'missing.xlsx'))}`, {
      method: 'PUT',
      body: new Uint8Array([1]),
    })
    expect(missingRes.status).toBe(404)

    const subdir = path.join(tempRoot, 'folder')
    await fs.mkdir(subdir)
    const dirRes = await app.request(`/api/files/binary?${query(subdir)}`, {
      method: 'PUT',
      body: new Uint8Array([1]),
    })
    expect(dirRes.status).toBe(404)

    // 6. Rejects wrong systemUser (403).
    const wrongUserParams = new URLSearchParams({ sessionId: session.id, systemUser: 'other', path: docPath })
    const wrongUserRes = await app.request(`/api/files/binary?${wrongUserParams}`, {
      method: 'PUT',
      body: new Uint8Array([1]),
    })
    expect(wrongUserRes.status).toBe(403)

    // 7. Rejects Content-Length exceeding 50 MB (413).
    const oversizedRes = await app.request(`/api/files/binary?${query(docPath)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(50 * MB + 1),
      },
      body: new Uint8Array([1]),
    })
    expect(oversizedRes.status).toBe(413)
  })
})
