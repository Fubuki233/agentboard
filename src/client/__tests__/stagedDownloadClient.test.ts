import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  awaitStagedDownload,
  requestDownloadTicket,
  triggerBrowserDownload,
} from '../lib/fileManagerApi'

const ctx = { sessionId: 's1', systemUser: 'zyh' }

let fetchCalls: { url: string; init?: RequestInit }[] = []
let ticketResponse: { status: number; body: unknown } = { status: 200, body: { mode: 'direct' } }
let statusReplies: unknown[] = []
const realFetch = globalThis.fetch
const realDocument = (globalThis as { document?: Document }).document

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

beforeEach(() => {
  fetchCalls = []
  ticketResponse = { status: 200, body: { mode: 'direct' } }
  statusReplies = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    fetchCalls.push({ url, init })
    if (url.includes('/api/files/download-ticket')) return json(ticketResponse.body, ticketResponse.status)
    if (url.includes('/api/files/download-status')) return json(statusReplies.shift())
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  ;(globalThis as { document?: Document }).document = realDocument
})

describe('staged download client API', () => {
  test('D7-API-1: requestDownloadTicket and awaitStagedDownload poll progress, resolve ready, and throw on failed', async () => {
    ticketResponse = {
      status: 201,
      body: { mode: 'staged', ticket: 'dl-1', name: 'archive.tar.gz', size: 1000 },
    }
    const ticket = await requestDownloadTicket(ctx, '/proj/archive.tar.gz')
    expect(ticket).toEqual({ mode: 'staged', ticket: 'dl-1', name: 'archive.tar.gz', size: 1000 })
    expect(fetchCalls[0].url).toContain('/api/files/download-ticket')
    expect(fetchCalls[0].init?.method).toBe('POST')
    expect(JSON.parse(String(fetchCalls[0].init?.body))).toEqual({
      sessionId: 's1',
      systemUser: 'zyh',
      path: '/proj/archive.tar.gz',
    })

    statusReplies = [
      { state: 'preparing', loaded: 250, total: 1000 },
      { state: 'preparing', loaded: 750, total: 1000 },
      { state: 'ready', name: 'archive.tar.gz', url: 'https://oss.example/dl-1?sig=1' },
    ]
    const progress: [number, number][] = []
    const ready = await awaitStagedDownload(
      'dl-1',
      (loaded, total) => progress.push([loaded, total]),
      { first: 1, interval: 1 }
    )
    expect(ready).toEqual({ name: 'archive.tar.gz', url: 'https://oss.example/dl-1?sig=1' })
    expect(progress).toEqual([
      [250, 1000],
      [750, 1000],
    ])
    expect(fetchCalls.slice(1).every((call) => call.url.includes('/api/files/download-status?ticket=dl-1'))).toBe(true)

    statusReplies = [{ state: 'failed', error: 'internal_error', message: 'OSS staging failed' }]
    await expect(awaitStagedDownload('dl-2', undefined, { first: 1, interval: 1 })).rejects.toThrow('OSS staging failed')
  })

  test('D7-API-2: triggerBrowserDownload appends anchor with rel/download, clicks, and removes it', () => {
    const attached: FakeAnchor[] = []
    const clicks: { attachedDuringClick: boolean; href: string; rel: string; download: string }[] = []

    class FakeAnchor {
      href = ''
      rel = ''
      download = ''
      style: Record<string, string> = {}
      parent: typeof fakeBody | null = null
      click() {
        clicks.push({
          attachedDuringClick: attached.includes(this),
          href: this.href,
          rel: this.rel,
          download: this.download,
        })
      }
      remove() {
        this.parent?.removeChild(this)
      }
    }

    const fakeBody = {
      appendChild(node: FakeAnchor) {
        attached.push(node)
        node.parent = this
        return node
      },
      removeChild(node: FakeAnchor) {
        const index = attached.indexOf(node)
        if (index >= 0) attached.splice(index, 1)
        node.parent = null
        return node
      },
    }

    ;(globalThis as { document: unknown }).document = {
      createElement(tag: string) {
        expect(tag).toBe('a')
        return new FakeAnchor()
      },
      body: fakeBody,
    }

    triggerBrowserDownload('https://oss.example/object?sig=1', 'report.bin')

    expect(clicks).toEqual([
      {
        attachedDuringClick: true,
        href: 'https://oss.example/object?sig=1',
        rel: 'noopener noreferrer',
        download: 'report.bin',
      },
    ])
    expect(attached).toEqual([])
  })
})
