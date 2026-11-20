/**
 * useTerminalAttachSize.test.tsx - Contract v1 case A4: the terminal-attach
 * message is not sent before the xterm is opened and fitted, and carries the
 * terminal's real dimensions at send time (never the 80x24 of an unopened
 * terminal). The xterm mock behaves like the real one in the one way that
 * matters here: FitAddon.fit() does nothing until Terminal.open() has run.
 */
import { afterEach, beforeEach, describe, expect, test, mock } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ServerMessage } from '@shared/types'

const globalAny = globalThis as typeof globalThis & {
  window?: Window
  document?: Document
  ResizeObserver?: typeof ResizeObserver
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalResizeObserver = globalAny.ResizeObserver

const FITTED = { cols: 92, rows: 53 }

class TerminalMock {
  static instances: TerminalMock[] = []
  cols = 80
  rows = 24
  opened = false
  element: HTMLElement | null = null
  options: Record<string, unknown> = {}
  buffer = { active: { viewportY: 0, baseY: 0, getLine: () => undefined } }
  fitAddon: FitAddonMock | null = null
  constructor(options: Record<string, unknown> = {}) {
    this.options = { ...options }
    TerminalMock.instances.push(this)
  }
  loadAddon(addon: unknown) {
    if (addon instanceof FitAddonMock) addon.terminal = this
  }
  open(container: HTMLElement) {
    this.opened = true
    this.element = container
  }
  reset() {}
  onData() {}
  attachCustomKeyEventHandler() { return true }
  attachCustomWheelEventHandler() { return true }
  registerLinkProvider() { return { dispose: () => {} } }
  write() {}
  paste() {}
  scrollToBottom() {}
  focus() {}
  hasSelection() { return false }
  getSelection() { return '' }
  refresh() {}
  dispose() {}
}

class FitAddonMock {
  terminal: TerminalMock | null = null
  fit() {
    if (!this.terminal?.opened) return
    this.terminal.cols = FITTED.cols
    this.terminal.rows = FITTED.rows
  }
}
class AddonMock {
  onContextLoss() {}
  dispose() {}
  serialize() { return '' }
}

mock.module('@xterm/xterm', () => ({ Terminal: TerminalMock }))
mock.module('@xterm/addon-fit', () => ({ FitAddon: FitAddonMock }))
mock.module('@xterm/addon-clipboard', () => ({ ClipboardAddon: AddonMock }))
mock.module('@xterm/addon-webgl', () => ({ WebglAddon: AddonMock }))
mock.module('@xterm/addon-search', () => ({ SearchAddon: AddonMock }))
mock.module('@xterm/addon-serialize', () => ({ SerializeAddon: AddonMock }))
mock.module('@xterm/addon-progress', () => ({ ProgressAddon: AddonMock }))
mock.module('@xterm/addon-web-links', () => ({ WebLinksAddon: AddonMock }))

const { useTerminal } = await import('../hooks/useTerminal')

function createContainer() {
  const rect = { left: 0, top: 0, right: 800, bottom: 240, width: 800, height: 240, x: 0, y: 0, toJSON: () => {} }
  const screen = { getBoundingClientRect: () => rect }
  const xtermRoot = { getBoundingClientRect: () => rect, querySelector: (s: string) => (s === '.xterm-screen' ? screen : null) }
  const textarea = { addEventListener: () => {}, removeEventListener: () => {}, setAttribute: () => {}, removeAttribute: () => {}, focus: () => {} }
  return {
    innerHTML: '',
    style: { cssText: '', setProperty: () => {} },
    offsetHeight: 100,
    closest: () => null,
    contains: () => false,
    getBoundingClientRect: () => rect,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (s: string) => (s === '.xterm-helper-textarea' ? textarea : s === '.xterm' ? xtermRoot : s === '.xterm-screen' ? screen : null),
  } as unknown as HTMLDivElement
}

function Harness(props: { sendMessage: (m: any) => void }) {
  const { containerRef } = useTerminal({
    sessionId: 'session-1',
    tmuxTarget: 'agentboard:@1',
    connectionStatus: 'connected',
    connectionEpoch: 0,
    sendMessage: props.sendMessage,
    subscribe: (_l: (m: ServerMessage) => void) => () => {},
    theme: { background: '#000' },
    fontSize: 12,
    lineHeight: 1,
    letterSpacing: 0,
    fontFamily: 'monospace',
    useWebGL: false,
  } as any)
  return <div ref={containerRef} />
}

let timers: Array<() => void> = []
let resolveFonts: () => void = () => {}

beforeEach(() => {
  TerminalMock.instances = []
  timers = []
  globalAny.window = {
    // Timers are queued and run by flushTimers(), so the test controls "time passing".
    setTimeout: ((cb: () => void) => { timers.push(cb); return timers.length }) as unknown as typeof setTimeout,
    clearTimeout: (() => {}) as typeof clearTimeout,
    setInterval: (() => 1) as unknown as typeof setInterval,
    clearInterval: (() => {}) as typeof clearInterval,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }),
    getSelection: () => ({ isCollapsed: true }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: ((cb: FrameRequestCallback) => { cb(0); return 1 }) as typeof requestAnimationFrame,
    cancelAnimationFrame: (() => {}) as typeof cancelAnimationFrame,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Window & typeof globalThis
  globalAny.document = {
    fonts: { ready: new Promise<void>((resolve) => { resolveFonts = resolve }) },
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
  globalAny.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterEach(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
  globalAny.ResizeObserver = originalResizeObserver
})

async function flushTimers() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve()
      const due = timers.splice(0)
      for (const cb of due) cb()
    })
  }
}

function mount() {
  // Every send records the terminal state at the moment of sending.
  const sent: Array<{ message: any; opened: boolean; cols: number; rows: number }> = []
  const sendMessage = (message: any) => {
    const t = TerminalMock.instances[0]
    sent.push({ message, opened: t.opened, cols: t.cols, rows: t.rows })
  }
  let renderer!: TestRenderer.ReactTestRenderer
  const container = createContainer()
  act(() => {
    renderer = TestRenderer.create(<Harness sendMessage={sendMessage} />, { createNodeMock: () => container })
  })
  return { sent, renderer }
}

const attaches = (sent: ReturnType<typeof mount>['sent']) => sent.filter((s) => s.message.type === 'terminal-attach')

describe('terminal-attach waits for an opened and fitted terminal (A4)', () => {
  test('no terminal-attach is sent while the terminal is still unopened (fonts not ready)', async () => {
    const { sent, renderer } = mount()
    await flushTimers() // far more than 50 ms pass, fonts.ready still pending
    expect(TerminalMock.instances[0].opened).toBe(false)
    expect(attaches(sent)).toHaveLength(0)
    act(() => renderer.unmount())
  })

  test('the attach sent once the terminal is open carries the fitted size, never the 80x24 default', async () => {
    const { sent, renderer } = mount()
    resolveFonts()
    await flushTimers()
    const found = attaches(sent)
    expect(found.length).toBeGreaterThanOrEqual(1)
    for (const a of found) {
      expect(a.opened).toBe(true)
      expect({ cols: a.message.cols, rows: a.message.rows }).toEqual(FITTED)
      // and the message agrees with the terminal's dimensions when it was sent
      expect({ cols: a.message.cols, rows: a.message.rows }).toEqual({ cols: a.cols, rows: a.rows })
    }
    act(() => renderer.unmount())
  })
})
