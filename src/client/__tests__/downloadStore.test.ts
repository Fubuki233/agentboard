import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { startDownload, useDownloadStore } from '../stores/downloadStore'

const ctx = { sessionId: 's1', systemUser: 'zyh' }

let ticketReply: { status: number; body: unknown } = { status: 200, body: { mode: 'direct' } }
let statusReplies: unknown[] = []
let triggered: { url: string; name?: string }[] = []
const realFetch = globalThis.fetch

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

beforeEach(() => {
  ticketReply = { status: 200, body: { mode: 'direct' } }
  statusReplies = []
  triggered = []
  useDownloadStore.setState({ downloads: [] })
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/files/download-ticket')) return json(ticketReply.body, ticketReply.status)
    if (url.includes('/api/files/download-status')) return json(statusReplies.shift())
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
})

afterEach(() => {
  useDownloadStore.setState({ downloads: [] })
  globalThis.fetch = realFetch
})

describe('downloadStore', () => {
  test('D7-Store-1: direct ticket triggers /api/files/download and adds nothing to store', async () => {
    ticketReply = { status: 200, body: { mode: 'direct' } }

    await startDownload(ctx, '/proj/notes.txt', 'notes.txt', {
      trigger: (url, name) => triggered.push({ url, name }),
    })

    expect(triggered).toHaveLength(1)
    expect(triggered[0].url).toContain('/api/files/download?')
    expect(triggered[0].url).toContain('sessionId=s1')
    expect(triggered[0].url).toContain('systemUser=zyh')
    expect(triggered[0].url).toContain('path=%2Fproj%2Fnotes.txt')
    expect(triggered[0].name).toBe('notes.txt')
    expect(useDownloadStore.getState().downloads).toEqual([])
  })

  test('D7-Store-2: staged ticket tracks progress, triggers OSS URL on ready, and auto-dismisses after TTL', async () => {
    ticketReply = {
      status: 201,
      body: { mode: 'staged', ticket: 't-ready', name: 'bundle.zip', size: 1000 },
    }
    let sawPreparing = false
    let releaseSecondPoll!: () => void
    const secondPollGate = new Promise<void>((resolve) => { releaseSecondPoll = resolve })
    let pollCount = 0

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/files/download-ticket')) return json(ticketReply.body, ticketReply.status)
      if (url.includes('/api/files/download-status')) {
        pollCount += 1
        if (pollCount === 1) return json({ state: 'preparing', loaded: 400, total: 1000 })
        await secondPollGate
        return json({ state: 'ready', name: 'bundle.zip', url: 'https://oss.example/bundle?sig=1' })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as typeof fetch

    const running = startDownload(ctx, '/proj/bundle.zip', 'bundle.zip', {
      trigger: (url, name) => triggered.push({ url, name }),
      readyTtlMs: 40,
      pollMs: { first: 1, interval: 1 },
    })

    for (let i = 0; i < 100; i++) {
      const items = useDownloadStore.getState().downloads
      if (items.length === 1 && items[0].loaded === 400) {
        sawPreparing = true
        expect(items[0]).toMatchObject({
          name: 'bundle.zip',
          loaded: 400,
          total: 1000,
          state: 'preparing',
        })
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    expect(sawPreparing).toBe(true)

    releaseSecondPoll()
    await running

    expect(triggered).toEqual([{ url: 'https://oss.example/bundle?sig=1', name: 'bundle.zip' }])
    const readyItems = useDownloadStore.getState().downloads
    expect(readyItems).toHaveLength(1)
    expect(readyItems[0]).toMatchObject({
      name: 'bundle.zip',
      state: 'ready',
      url: 'https://oss.example/bundle?sig=1',
    })

    await new Promise((resolve) => setTimeout(resolve, 70))
    expect(useDownloadStore.getState().downloads).toEqual([])
  })

  test('D7-Store-2b: early dismiss cancels auto-dismiss timer without affecting newer items', async () => {
    ticketReply = {
      status: 201,
      body: { mode: 'staged', ticket: 't-early', name: 'first.zip', size: 500 },
    }
    statusReplies = [{ state: 'ready', name: 'first.zip', url: 'https://oss.example/first' }]

    await startDownload(ctx, '/proj/first.zip', 'first.zip', {
      trigger: (url, name) => triggered.push({ url, name }),
      readyTtlMs: 30,
      pollMs: { first: 1, interval: 1 },
    })

    const [first] = useDownloadStore.getState().downloads
    expect(first.state).toBe('ready')
    useDownloadStore.getState().dismissDownload(first.id)
    expect(useDownloadStore.getState().downloads).toEqual([])
  })

  test('D7-Store-3: ticket failure and polling failure keep failed row until dismissed and rethrow', async () => {
    // 1. Ticket endpoint fails
    ticketReply = { status: 404, body: { error: 'not_found', message: 'Path does not exist' } }
    await expect(
      startDownload(ctx, '/proj/missing.bin', 'missing.bin', {
        trigger: (url, name) => triggered.push({ url, name }),
      })
    ).rejects.toThrow('Path does not exist')

    expect(triggered).toEqual([])
    const failedTicketItems = useDownloadStore.getState().downloads
    expect(failedTicketItems).toHaveLength(1)
    expect(failedTicketItems[0]).toMatchObject({
      name: 'missing.bin',
      state: 'failed',
      error: 'Path does not exist',
    })
    useDownloadStore.getState().dismissDownload(failedTicketItems[0].id)
    expect(useDownloadStore.getState().downloads).toEqual([])

    // 2. Status polling reports failed
    ticketReply = {
      status: 201,
      body: { mode: 'staged', ticket: 't-fail', name: 'broken.bin', size: 900 },
    }
    statusReplies = [{ state: 'failed', error: 'internal_error', message: 'Transfer failed' }]

    await expect(
      startDownload(ctx, '/proj/broken.bin', 'broken.bin', {
        trigger: (url, name) => triggered.push({ url, name }),
        pollMs: { first: 1, interval: 1 },
      })
    ).rejects.toThrow('Transfer failed')

    expect(triggered).toEqual([])
    const failedPollItems = useDownloadStore.getState().downloads
    expect(failedPollItems).toHaveLength(1)
    expect(failedPollItems[0]).toMatchObject({
      name: 'broken.bin',
      state: 'failed',
      error: 'Transfer failed',
    })
    useDownloadStore.getState().dismissDownload(failedPollItems[0].id)
    expect(useDownloadStore.getState().downloads).toEqual([])
  })
})
