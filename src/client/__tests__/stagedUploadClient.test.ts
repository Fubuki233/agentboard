import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { STAGED_UPLOAD_MIN_BYTES } from '@shared/stagedUpload'
import { uploadFile } from '../lib/fileManagerApi'

const ctx = { sessionId: 's1', systemUser: 'zyh' }

interface XhrCall { method: string; url: string; body: unknown }

let xhrCalls: XhrCall[] = []
let fetchCalls: { url: string; init?: RequestInit }[] = []
let statusReplies: unknown[] = []
const realFetch = globalThis.fetch
const realXhr = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest

class FakeXhr {
  status = 0
  responseText = ''
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private call: XhrCall = { method: '', url: '', body: null }
  open(method: string, url: string) { this.call.method = method; this.call.url = url }
  setRequestHeader() {}
  send(body: unknown) {
    this.call.body = body
    xhrCalls.push(this.call)
    queueMicrotask(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 20 })
      this.status = 200
      this.onload?.()
    })
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

beforeEach(() => {
  xhrCalls = []
  fetchCalls = []
  statusReplies = []
  ;(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    fetchCalls.push({ url, init })
    if (url.includes('/api/files/upload-ticket')) return json({ mode: 'staged', ticket: 't1', url: 'https://fake-oss.invalid/agentboard-tmp/k?sig=1' }, 201)
    if (url.includes('/api/files/upload-complete')) return json({ state: 'receiving', loaded: 0, total: 100 }, 202)
    if (url.includes('/api/files/upload-status')) return json(statusReplies.shift())
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  ;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = realXhr
})

describe('uploadFile staged flow', () => {
  test('A1: file below the threshold posts directly without asking for a ticket', async () => {
    const file = new File([new Uint8Array(STAGED_UPLOAD_MIN_BYTES - 1)], 'small.bin')
    await uploadFile(ctx, '/proj', file)

    expect(fetchCalls).toEqual([])
    expect(xhrCalls).toHaveLength(1)
    expect(xhrCalls[0].method).toBe('POST')
    expect(xhrCalls[0].url).toContain('/api/files/upload?')
    expect(xhrCalls[0].url).not.toContain('upload-ticket')
    expect(xhrCalls[0].body).toBe(file)
  })

  test('A2: large file goes ticket, PUT to the OSS url, complete, then polls until done', async () => {
    statusReplies = [
      { state: 'receiving', loaded: 60, total: 100 },
      { state: 'done', name: 'big.bin' },
    ]
    const file = new File([new Uint8Array(STAGED_UPLOAD_MIN_BYTES)], 'big.bin')
    const progress: [number, number, string][] = []
    await uploadFile(ctx, '/proj', file, (loaded, total, phase) => progress.push([loaded, total, phase]))

    expect(xhrCalls).toHaveLength(1)
    expect(xhrCalls[0].method).toBe('PUT')
    expect(xhrCalls[0].url).toBe('https://fake-oss.invalid/agentboard-tmp/k?sig=1')
    expect(xhrCalls[0].body).toBe(file)
    const paths = fetchCalls.map((call) => new URL(call.url, 'http://x').pathname.replace(/^.*\/api/, '/api'))
    expect(paths).toEqual([
      '/api/files/upload-ticket',
      '/api/files/upload-complete',
      '/api/files/upload-status',
      '/api/files/upload-status',
    ])
    expect(fetchCalls[2].url).toContain('ticket=t1')
    expect(progress).toContainEqual([10, 20, 'sending'])
    expect(progress).toContainEqual([60, 100, 'receiving'])
  }, 10000)
})
