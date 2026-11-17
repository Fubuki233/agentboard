import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { ServerMessage } from '@shared/types'
import { WebSocketManager, sendOnSharedConnection, subscribeToChannel } from '../hooks/useWebSocket'

class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  sent: string[] = []
  bufferedAmount = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code: 1000, reason: '', wasClean: true } as CloseEvent)
  }

  triggerOpen() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  triggerMessage(payload: unknown) {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) })
  }
}

const globalAny = globalThis as unknown as { window?: unknown; WebSocket?: unknown }
const originalWindow = globalAny.window
const originalWebSocket = globalAny.WebSocket

beforeEach(() => {
  FakeWebSocket.instances = []
  globalAny.window = {
    location: { protocol: 'http:', host: 'localhost:1234' },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    dispatchEvent: () => true,
  }
  globalAny.WebSocket = FakeWebSocket
})

afterEach(() => {
  globalAny.window = originalWindow
  globalAny.WebSocket = originalWebSocket
})

function openManager() {
  const manager = new WebSocketManager()
  manager.connect()
  const ws = FakeWebSocket.instances[0]!
  ws.triggerOpen()
  return { manager, ws }
}

const sessions = { type: 'sessions', sessions: [] }

describe('WebSocketManager channels', () => {
  test('subscribe receives only messages without a channel', () => {
    const { manager, ws } = openManager()
    const main: ServerMessage[] = []
    manager.subscribe((m) => main.push(m))

    ws.triggerMessage(sessions)
    ws.triggerMessage({ ...sessions, channel: 'pane-a' })
    ws.triggerMessage({ type: 'terminal-output', sessionId: 's', data: 'x', channel: 'pane-b' })

    expect(main).toHaveLength(1)
    expect(main[0]?.type).toBe('sessions')
  })

  test('subscribeChannel receives only its own channel', () => {
    const { manager, ws } = openManager()
    const a: ServerMessage[] = []
    const b: ServerMessage[] = []
    manager.subscribeChannel('pane-a', (m) => a.push(m))
    manager.subscribeChannel('pane-b', (m) => b.push(m))

    ws.triggerMessage(sessions)
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'pane-a' })
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'pane-a' })
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'pane-b' })
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'unknown' })

    expect(a).toHaveLength(2)
    expect(b).toHaveLength(1)
  })

  test('several listeners on one channel all receive, and each unsubscribes on its own', () => {
    const { manager, ws } = openManager()
    const first: ServerMessage[] = []
    const second: ServerMessage[] = []
    const offFirst = manager.subscribeChannel('c', (m) => first.push(m))
    manager.subscribeChannel('c', (m) => second.push(m))

    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'c' })
    offFirst()
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'c' })

    expect(first).toHaveLength(1)
    expect(second).toHaveLength(2)
  })

  test('removing the last listener drops the channel entry, a later subscribe works again', () => {
    const { manager, ws } = openManager()
    const internals = manager as unknown as { channelListeners: Map<string, Set<unknown>> }
    const off = manager.subscribeChannel('c', () => {})
    expect(internals.channelListeners.has('c')).toBe(true)
    off()
    expect(internals.channelListeners.has('c')).toBe(false)
    off() // idempotent

    const got: ServerMessage[] = []
    manager.subscribeChannel('c', (m) => got.push(m))
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'c' })
    expect(got).toHaveLength(1)
  })

  test('a stale unsubscribe does not remove a newer subscription of the same channel', () => {
    const { manager, ws } = openManager()
    const offOld = manager.subscribeChannel('c', () => {})
    offOld()
    const got: ServerMessage[] = []
    manager.subscribeChannel('c', (m) => got.push(m))
    offOld()
    ws.triggerMessage({ type: 'terminal-ready', sessionId: 's', channel: 'c' })
    expect(got).toHaveLength(1)
  })

  test('untagged terminal-debug-dump-request reaches main and every channel listener', () => {
    const { manager, ws } = openManager()
    const main: ServerMessage[] = []
    const a: ServerMessage[] = []
    const b: ServerMessage[] = []
    manager.subscribe((m) => main.push(m))
    manager.subscribeChannel('a', (m) => a.push(m))
    manager.subscribeChannel('b', (m) => b.push(m))

    ws.triggerMessage({ type: 'terminal-debug-dump-request', requestId: 'r1' })

    expect(main.map((m) => m.type)).toEqual(['terminal-debug-dump-request'])
    expect(a.map((m) => m.type)).toEqual(['terminal-debug-dump-request'])
    expect(b.map((m) => m.type)).toEqual(['terminal-debug-dump-request'])
  })

  test('a channel-tagged debug dump request goes to that channel only', () => {
    const { manager, ws } = openManager()
    const main: ServerMessage[] = []
    const a: ServerMessage[] = []
    const b: ServerMessage[] = []
    manager.subscribe((m) => main.push(m))
    manager.subscribeChannel('a', (m) => a.push(m))
    manager.subscribeChannel('b', (m) => b.push(m))

    ws.triggerMessage({ type: 'terminal-debug-dump-request', requestId: 'r1', channel: 'a' })

    expect(main).toHaveLength(0)
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(0)
  })

  test('other untagged messages never reach channel listeners', () => {
    const { manager, ws } = openManager()
    const a: ServerMessage[] = []
    manager.subscribeChannel('a', (m) => a.push(m))
    ws.triggerMessage(sessions)
    ws.triggerMessage({ type: 'error', message: 'x' })
    expect(a).toHaveLength(0)
  })

  test('pong carrying a channel is not delivered to any listener', () => {
    const { manager, ws } = openManager()
    const seen: ServerMessage[] = []
    manager.subscribe((m) => seen.push(m))
    manager.subscribeChannel('a', (m) => seen.push(m))
    ws.triggerMessage({ type: 'pong' })
    expect(seen).toHaveLength(0)
  })

  test('malformed payloads are ignored with channels subscribed', () => {
    const { manager, ws } = openManager()
    const a: ServerMessage[] = []
    manager.subscribeChannel('a', (m) => a.push(m))
    ws.triggerMessage('{not json')
    expect(a).toHaveLength(0)
  })

  test('send serialises the channel field', () => {
    const { manager, ws } = openManager()
    const ok = manager.send({ type: 'terminal-detach', sessionId: 's', channel: 'pane-a' })
    expect(ok).toBe(true)
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ type: 'terminal-detach', sessionId: 's', channel: 'pane-a' })
  })

  test('send without a channel has no channel key', () => {
    const { manager, ws } = openManager()
    manager.send({ type: 'terminal-detach', sessionId: 's' })
    expect('channel' in JSON.parse(ws.sent.at(-1)!)).toBe(false)
  })

  test('send returns false when the socket is not open', () => {
    const manager = new WebSocketManager()
    expect(manager.send({ type: 'terminal-channel-close', channel: 'c' })).toBe(false)
  })
})

describe('shared connection helpers', () => {
  test('sendOnSharedConnection is false while not connected', () => {
    expect(sendOnSharedConnection({ type: 'terminal-channel-close', channel: 'c' })).toBe(false)
  })

  test('subscribeToChannel returns an unsubscribe function', () => {
    const off = subscribeToChannel('shared-c', () => {})
    expect(typeof off).toBe('function')
    off()
  })
})
