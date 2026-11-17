import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ServerMessage } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'
import { createChannelName, usePaneConnection } from '../hooks/usePaneConnection'
import { disconnectWebSocket, useWebSocket } from '../hooks/useWebSocket'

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
}

const globalAny = globalThis as unknown as { window?: unknown; WebSocket?: unknown }
const originalWindow = globalAny.window
const originalWebSocket = globalAny.WebSocket

type PaneApi = ReturnType<typeof usePaneConnection>
let renderers: TestRenderer.ReactTestRenderer[] = []

beforeEach(() => {
  FakeWebSocket.instances = []
  renderers = []
  globalAny.window = {
    location: { protocol: 'http:', host: 'localhost:1234' },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  }
  globalAny.WebSocket = FakeWebSocket
  useSessionStore.setState({ connectionStatus: 'connecting', connectionError: null, connectionEpoch: 0 })
})

afterEach(() => {
  for (const renderer of renderers) act(() => renderer.unmount())
  disconnectWebSocket()
  globalAny.window = originalWindow
  globalAny.WebSocket = originalWebSocket
})

function mount(node: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(node)
  })
  renderers.push(renderer)
  return renderer
}

/** The page's own connection, opened once for the shared manager. */
function mountPage() {
  function Page() {
    useWebSocket()
    return null
  }
  const renderer = mount(<Page />)
  const ws = FakeWebSocket.instances[0]!
  act(() => {
    ws.readyState = FakeWebSocket.OPEN
    ws.onopen?.()
  })
  return { renderer, ws }
}

function mountPane() {
  const ref: { current: PaneApi | null } = { current: null }
  function Pane() {
    ref.current = usePaneConnection()
    return null
  }
  const renderer = mount(<Pane />)
  return { ref, renderer }
}

describe('createChannelName', () => {
  test('returns unique names that satisfy the server rule', () => {
    const names = Array.from({ length: 500 }, () => createChannelName())
    expect(new Set(names).size).toBe(500)
    for (const name of names) expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })
})

describe('usePaneConnection', () => {
  test('opens no WebSocket of its own', () => {
    const { ws } = mountPage()
    mountPane()
    mountPane()
    expect(FakeWebSocket.instances).toEqual([ws])
  })

  test('without the page connection mounted it does not create a socket either', () => {
    mountPane()
    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  test('sendMessage adds the pane channel on the shared socket', () => {
    const { ws } = mountPage()
    const { ref } = mountPane()
    act(() => ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's1' }))
    const sent = JSON.parse(ws.sent.at(-1)!)
    expect(sent.type).toBe('terminal-detach')
    expect(sent.sessionId).toBe('s1')
    expect(sent.channel).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })

  test('two panes use different channels, a pane keeps its channel across rerenders', () => {
    const { ws } = mountPage()
    const a = mountPane()
    const b = mountPane()
    act(() => a.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    const firstA = JSON.parse(ws.sent.at(-1)!).channel
    act(() => b.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    const channelB = JSON.parse(ws.sent.at(-1)!).channel
    act(() => useSessionStore.getState().setConnectionState('connected', null, 9))
    act(() => a.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    expect(channelB).not.toBe(firstA)
    expect(JSON.parse(ws.sent.at(-1)!).channel).toBe(firstA)
  })

  test('subscribe sees only its own channel', () => {
    const { ws } = mountPage()
    const a = mountPane()
    const b = mountPane()
    act(() => a.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    const channelA = JSON.parse(ws.sent.at(-1)!).channel as string
    act(() => b.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    const channelB = JSON.parse(ws.sent.at(-1)!).channel as string

    const seenA: ServerMessage[] = []
    const seenB: ServerMessage[] = []
    const offA = a.ref.current!.subscribe((m) => seenA.push(m))
    b.ref.current!.subscribe((m) => seenB.push(m))

    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'terminal-ready', sessionId: 's', channel: channelA }) })
      ws.onmessage?.({ data: JSON.stringify({ type: 'terminal-ready', sessionId: 's', channel: channelB }) })
      ws.onmessage?.({ data: JSON.stringify({ type: 'sessions', sessions: [] }) })
    })
    expect(seenA).toHaveLength(1)
    expect(seenB).toHaveLength(1)

    offA()
    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'terminal-ready', sessionId: 's', channel: channelA }) })
    })
    expect(seenA).toHaveLength(1)
  })

  test('connectionStatus and connectionEpoch come from the session store', () => {
    const { ref } = mountPane()
    expect(ref.current!.connectionStatus).toBe('connecting')
    expect(ref.current!.connectionEpoch).toBe(0)

    act(() => useSessionStore.getState().setConnectionState('connected', null, 3))
    expect(ref.current!.connectionStatus).toBe('connected')
    expect(ref.current!.connectionEpoch).toBe(3)

    act(() => useSessionStore.getState().setConnectionState('reconnecting', null, 4))
    expect(ref.current!.connectionStatus).toBe('reconnecting')
    expect(ref.current!.connectionEpoch).toBe(4)
  })

  test('unmounting sends terminal-channel-close for the pane channel', () => {
    const { ws } = mountPage()
    const pane = mountPane()
    act(() => pane.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    const channel = JSON.parse(ws.sent.at(-1)!).channel as string
    const before = ws.sent.length

    act(() => pane.renderer.unmount())
    renderers = renderers.filter((r) => r !== pane.renderer)

    expect(ws.sent.slice(before).map((s) => JSON.parse(s))).toEqual([
      { type: 'terminal-channel-close', channel },
    ])
  })

  test('unmounting one pane does not close another pane channel', () => {
    const { ws } = mountPage()
    const a = mountPane()
    const b = mountPane()
    act(() => b.ref.current!.sendMessage({ type: 'terminal-detach', sessionId: 's' }))
    const channelB = JSON.parse(ws.sent.at(-1)!).channel as string
    const before = ws.sent.length
    act(() => a.renderer.unmount())
    renderers = renderers.filter((r) => r !== a.renderer)
    const closes = ws.sent.slice(before).map((s) => JSON.parse(s))
    expect(closes).toHaveLength(1)
    expect(closes[0].channel).not.toBe(channelB)
  })

  test('sendMessage and subscribe are stable between renders', () => {
    mountPage()
    const pane = mountPane()
    const first = pane.ref.current!
    act(() => useSessionStore.getState().setConnectionState('connected', null, 1))
    expect(pane.ref.current!.sendMessage).toBe(first.sendMessage)
    expect(pane.ref.current!.subscribe).toBe(first.subscribe)
  })
})
