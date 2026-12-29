import { afterEach, beforeEach, describe, expect, test, mock } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import ArchiveIcon from '@untitledui-icons/react/line/esm/ArchiveIcon'
import type { AgentSession, ServerMessage, Session } from '@shared/types'
import { useThemeStore } from '../stores/themeStore'
import { useSessionStore } from '../stores/sessionStore'

const globalAny = globalThis as typeof globalThis & {
  document?: Document
  localStorage?: Storage
  navigator?: Navigator
  window?: Window & typeof globalThis
  ResizeObserver?: typeof ResizeObserver
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalLocalStorage = globalAny.localStorage
const originalNavigator = globalAny.navigator
const originalResizeObserver = globalAny.ResizeObserver
const originalFetch = globalThis.fetch

class TerminalMock {
  static instances: TerminalMock[] = []
  cols = 80
  rows = 24
  options: Record<string, unknown> = {}
  buffer = { active: { viewportY: 0, baseY: 0 } }
  element: HTMLElement | null = null
  scrollCalls = 0
  private wheelHandler?: (event: WheelEvent) => boolean

  constructor() {
    TerminalMock.instances.push(this)
  }

  loadAddon() {}

  open(container: HTMLElement) {
    this.element = container
  }

  reset() {}

  onData() {}

  attachCustomKeyEventHandler() {
    return true
  }

  attachCustomWheelEventHandler(handler: (event: WheelEvent) => boolean) {
    this.wheelHandler = handler
    return true
  }

  write() {}

  scrollToBottom() {
    this.scrollCalls += 1
  }

  focus() {}

  hasSelection() {
    return false
  }

  getSelection() {
    return ''
  }

  dispose() {}

  refresh() {}

  emitWheel(event: WheelEvent) {
    return this.wheelHandler?.(event)
  }
}

mock.module('@xterm/xterm', () => ({ Terminal: TerminalMock }))
mock.module('@xterm/addon-fit', () => ({
  FitAddon: class { fit() {} },
}))
mock.module('@xterm/addon-clipboard', () => ({
  ClipboardAddon: class {},
}))
mock.module('@xterm/addon-webgl', () => ({
  WebglAddon: class { dispose() {} },
}))
mock.module('@xterm/addon-search', () => ({
  SearchAddon: class {},
}))
mock.module('@xterm/addon-serialize', () => ({
  SerializeAddon: class {},
}))
mock.module('@xterm/addon-progress', () => ({
  ProgressAddon: class {},
}))
mock.module('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {},
}))

const { default: Terminal } = await import('../components/Terminal')

const baseSession: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:1',
  projectPath: '/tmp/alpha',
  status: 'working',
  lastActivity: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  source: 'managed',
}

const secondSession: Session = {
  id: 'session-2',
  name: 'beta',
  tmuxWindow: 'agentboard:2',
  projectPath: '/tmp/beta',
  status: 'waiting',
  lastActivity: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  source: 'managed',
}

const hibernatingSession: AgentSession = {
  sessionId: 'hibernating-1',
  logFilePath: '/tmp/hibernating-1.jsonl',
  projectPath: '/tmp/alpha',
  agentType: 'claude',
  displayName: 'alpha-hibernating',
  createdAt: '2024-01-01T00:00:00.000Z',
  lastActivityAt: '2024-01-01T00:00:00.000Z',
  isActive: false,
  isPinned: true,
}

function createStorage(): Storage {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
  } as Storage
}

function createContainerMock() {
  const listeners = new Map<string, EventListener>()
  const input = {
    focus: () => {},
    select: () => {},
  } as unknown as HTMLInputElement
  const textarea = {
    addEventListener: (_event: string, _handler: EventListener) => {},
    removeEventListener: (_event: string, _handler: EventListener) => {},
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
  } as unknown as HTMLTextAreaElement

  const container = {
    innerHTML: '',
    addEventListener: (event: string, handler: EventListener) => {
      listeners.set(event, handler)
    },
    removeEventListener: (event: string, handler: EventListener) => {
      if (listeners.get(event) === handler) {
        listeners.delete(event)
      }
    },
    contains: () => false,
    focus: () => {},
    querySelector: (selector: string) =>
      selector === '.xterm-helper-textarea' ? textarea : null,
  } as unknown as HTMLDivElement

  const createNodeMock = (element: { type?: unknown }) => {
    if (element.type === 'input') return input
    if (element.type === 'div') return container
    return null
  }

  return { container, createNodeMock }
}

beforeEach(() => {
  TerminalMock.instances = []

  globalAny.localStorage = createStorage()
  globalAny.navigator = {
    userAgent: 'Chrome',
    platform: 'MacIntel',
    maxTouchPoints: 0,
    clipboard: { writeText: () => Promise.resolve() },
    vibrate: () => true,
  } as unknown as Navigator

  globalAny.window = {
    setTimeout: (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout,
    clearTimeout: (() => {}) as typeof clearTimeout,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    devicePixelRatio: 1,
  } as unknown as Window & typeof globalThis

  globalAny.document = {
    fonts: { ready: Promise.resolve() },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
  } as unknown as Document

  globalAny.ResizeObserver = class ResizeObserverMock {
    private callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe() {
      this.callback([], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  }

  useThemeStore.setState({ theme: 'dark' })
  useSessionStore.setState({ preferWindowName: false })
})

afterEach(() => {
  useThemeStore.setState({ theme: 'dark' })
  globalAny.window = originalWindow
  globalAny.document = originalDocument
  globalAny.localStorage = originalLocalStorage
  globalAny.navigator = originalNavigator
  globalAny.ResizeObserver = originalResizeObserver
  globalThis.fetch = originalFetch
})

const menuIds = (root: TestRenderer.ReactTestInstance) =>
  root
    .findAll((node) => node.type === 'button' && String(node.props['data-testid']).startsWith('session-menu-'))
    .map((node) => String(node.props['data-testid']).slice('session-menu-'.length))

describe('Terminal', () => {
  test('the phone title bar holds the tabs, and its menu only session actions', () => {
    const closeTab = mock(() => {})
    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={() => {}}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={() => {}}
          phoneBar={{
            menuButton: null,
            tabs: [{ id: baseSession.id, name: 'alpha', column: 'running' }],
            onSelectTab: () => {},
            onNewTerminal: () => {},
            onCloseTab: closeTab,
          }}
        />,
        { createNodeMock }
      )
    })

    const tab = renderer.root.findByProps({ 'data-testid': `phone-terminal-tab-${baseSession.id}` })
    expect(tab.props['aria-selected']).toBe(true)
    act(() => renderer.root.findByProps({ title: 'More options' }).props.onClick())
    expect(menuIds(renderer.root)).toEqual(['closeTab', 'rename', 'end'])
    act(() => renderer.root.findByProps({ 'data-testid': 'session-menu-closeTab' }).props.onClick())
    expect(closeTab).toHaveBeenCalledTimes(1)

    act(() => renderer.unmount())
  })

  test('does not show a separate indicator for tmux copy mode', async () => {
    const listeners: Array<(message: ServerMessage) => void> = []
    const sentMessages: unknown[] = []
    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    await act(async () => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={(message) => sentMessages.push(message)}
          subscribe={(listener) => {
            listeners.push(listener)
            return () => {}
          }}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={() => {}}
        />,
        { createNodeMock },
      )
      // Wait for document.fonts.ready: attach runs once xterm is opened
      await Promise.resolve()
    })

    act(() => {
      listeners[0]?.({
        type: 'tmux-copy-mode-status',
        sessionId: baseSession.id,
        inCopyMode: true,
        appMouse: true,
      })
    })

    expect(renderer.root.findAllByProps({ title: 'Exit tmux copy mode and return to live output' })).toHaveLength(0)
    const scrollButton = renderer.root.findByProps({ title: 'Scroll to bottom' })
    expect(scrollButton.props.className).toContain('bg-blue-600/90')
    expect(scrollButton.props.className).not.toContain('amber')

    act(() => {
      scrollButton.props.onClick()
    })

    expect(sentMessages[sentMessages.length - 1]).toEqual({
      type: 'tmux-cancel-copy-mode',
      sessionId: baseSession.id,
    })

    act(() => {
      renderer.unmount()
    })
  })

  test('shows scroll button and handles more menu actions', () => {
    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    const sentMessages: unknown[] = []
    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={(msg) => { sentMessages.push(msg) }}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={() => {}}
        />,
        {
          createNodeMock,
        }
      )
    })

    const terminalInstance = TerminalMock.instances[0]
    if (!terminalInstance) {
      throw new Error('Expected terminal instance')
    }

    act(() => {
      terminalInstance.emitWheel({ deltaY: -30 } as WheelEvent)
    })

    expect(renderer.root.findAllByProps({ title: 'Exit tmux copy mode and return to live output' })).toHaveLength(0)

    // File manager is a header button now, reachable without the More menu.
    const fileManagerButton = renderer.root.findAll(
      (node) => node.type === 'button' && node.props['data-testid'] === 'open-file-manager'
    )[0]
    expect(fileManagerButton).toBeDefined()
    expect(fileManagerButton?.props['aria-label']).toBe('File manager')

    const moreButton = renderer.root.findByProps({ title: 'More options' })

    act(() => {
      moreButton.props.onClick()
    })

    const moreMenuFileButtons = renderer.root.findAllByType('button').filter(
      (button) => {
        const children = button.props.children
        return Array.isArray(children)
          ? children.some((child: unknown) => child === 'File manager')
          : children === 'File manager'
      }
    )
    expect(moreMenuFileButtons).toHaveLength(0)

    expect(menuIds(renderer.root)).toEqual(['rename', 'end'])

    act(() => {
      renderer.unmount()
    })
  })

  test('renames and kills session', () => {
    const renamed: Array<{ id: string; name: string }> = []
    const killed: Array<{ id: string; source: string | undefined }> = []

    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={() => {}}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={(id, source) => killed.push({ id, source })}
          onRenameSession={(id, name) => renamed.push({ id, name })}
          onResumeSession={() => {}}
        />,
        {
          createNodeMock,
        }
      )
    })

    const moreButton = renderer.root.findByProps({ title: 'More options' })

    act(() => {
      moreButton.props.onClick()
    })

    // Find rename button (now has icon + text as children)
    const renameButton = renderer.root.findAllByType('button').find(
      (button) => {
        const children = button.props.children
        if (Array.isArray(children)) {
          return children.some((child: unknown) => child === 'Rename')
        }
        return children === 'Rename'
      }
    )

    if (!renameButton) {
      throw new Error('Expected rename button')
    }

    act(() => {
      renameButton.props.onClick()
    })

    const input = renderer.root.findAllByType('input').find(
      (candidate) => candidate.props.type !== 'file'
    )
    if (!input) throw new Error('Expected rename input')

    act(() => {
      input.props.onChange({ target: { value: ' beta ' } })
    })

    act(() => {
      input.props.onKeyDown({
        key: 'Enter',
        preventDefault: () => {},
      })
    })

    expect(renamed).toEqual([{ id: baseSession.id, name: 'beta' }])

    expect(renderer.root.findAllByProps({ 'aria-label': 'Kill session' })).toHaveLength(0)

    act(() => {
      moreButton.props.onClick()
    })

    const killButton = renderer.root.findAllByType('button').find(
      (button) => button.props['data-testid'] === 'session-menu-end'
    )

    if (!killButton) {
      throw new Error('Expected kill button')
    }

    act(() => {
      killButton.props.onClick()
    })

    const confirmButton = renderer.root.findAllByType('button').find(
      (button) => button.props.children === 'Kill Session'
    )

    if (!confirmButton) {
      throw new Error('Expected confirm button')
    }

    act(() => {
      confirmButton.props.onClick()
    })

    expect(killed).toEqual([
      { id: baseSession.id, source: 'terminal_confirm_modal' },
    ])

    act(() => {
      renderer.unmount()
    })
  })

  test('keeps hibernate in the more menu with an archive icon', () => {
    const hibernated: string[] = []
    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={{ ...baseSession, agentSessionId: 'agent-session-1' }}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={() => {}}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={() => {}}
          onHibernateSession={(id) => hibernated.push(id)}
        />,
        { createNodeMock }
      )
    })

    expect(renderer.root.findAllByProps({ 'aria-label': 'Hibernate session' })).toHaveLength(0)

    const moreButton = renderer.root.findByProps({ title: 'More options' })
    act(() => moreButton.props.onClick())

    const hibernateButton = renderer.root.findAllByType('button').find((button) => {
      const children = button.props.children
      return Array.isArray(children) && children.includes('Hibernate')
    })
    expect(hibernateButton).toBeDefined()
    expect(renderer.root.findAllByType(ArchiveIcon)).toHaveLength(1)

    act(() => hibernateButton?.props.onClick())
    expect(hibernated).toEqual(['agent-session-1'])

    act(() => renderer.unmount())
  })

  test('keyboard button exits copy-mode when active', () => {
    const sentMessages: unknown[] = []

    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={(msg) => { sentMessages.push(msg) }}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={() => {}}
        />,
        {
          createNodeMock,
        }
      )
    })

    const terminalInstance = TerminalMock.instances[0]
    if (!terminalInstance) {
      throw new Error('Expected terminal instance')
    }

    act(() => {
      terminalInstance.emitWheel({ deltaY: -60 } as WheelEvent)
    })

    const keyboardButton = renderer.root.findByProps({ 'aria-label': 'Show keyboard' })
    act(() => {
      keyboardButton.props.onClick()
    })

    expect(
      sentMessages.some(
        (msg) =>
          msg &&
          typeof msg === 'object' &&
          (msg as { type?: string }).type === 'tmux-cancel-copy-mode'
      )
    ).toBe(true)

    act(() => {
      renderer.unmount()
    })
  })

  test('shows the connection status in the header', () => {
    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="reconnecting"
          sendMessage={() => {}}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={() => {}}
        />,
        {
          createNodeMock,
        }
      )
    })

    const html = JSON.stringify(renderer.toJSON())
    expect(html).toContain('reconnecting')

    act(() => {
      renderer.unmount()
    })
  })

  test('rename submits only when name changes', () => {
    const renamed: Array<{ id: string; name: string }> = []
    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <Terminal
          session={baseSession}
          sessions={[baseSession]}
          connectionStatus="connected"
          sendMessage={() => {}}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={(id, name) => renamed.push({ id, name })}
          onResumeSession={() => {}}
        />,
        {
          createNodeMock,
        }
      )
    })

    const moreButton = renderer.root.findByProps({ title: 'More options' })
    act(() => {
      moreButton.props.onClick()
    })

    const renameButton = renderer.root.findAllByType('button').find((button) => {
      const children = button.props.children
      if (Array.isArray(children)) {
        return children.some((child: unknown) => child === 'Rename')
      }
      return children === 'Rename'
    })

    if (!renameButton) {
      throw new Error('Expected rename button')
    }

    act(() => {
      renameButton.props.onClick()
    })

    const input = renderer.root.findAllByType('input').find(
      (candidate) => candidate.props.type !== 'file'
    )
    if (!input) throw new Error('Expected rename input')
    act(() => {
      input.props.onKeyDown({
        key: 'Enter',
        preventDefault: () => {},
      })
    })

    expect(renamed).toEqual([])

    act(() => {
      renderer.unmount()
    })
  })

  test('renders hibernating placeholder and wakes without attaching terminal', async () => {
    const resumeCalls: string[] = []
    const sentMessages: unknown[] = []
    globalThis.fetch = ((async () =>
      new Response(
        JSON.stringify({
          sessionId: hibernatingSession.sessionId,
          displayName: hibernatingSession.displayName,
          projectPath: hibernatingSession.projectPath,
          agentType: hibernatingSession.agentType,
          lastActivityAt: hibernatingSession.lastActivityAt,
          totalLines: 1,
          startLine: 0,
          endLine: 1,
          hasMoreBefore: false,
          lines: [
            JSON.stringify({
              type: 'user',
              message: { role: 'user', content: [{ type: 'text', text: 'wake me later' }] },
            }),
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      )) as unknown as typeof fetch)

    const { createNodeMock } = createContainerMock()
    let renderer!: TestRenderer.ReactTestRenderer

    await act(async () => {
      renderer = TestRenderer.create(
        <Terminal
          session={null}
          hibernatingSession={hibernatingSession}
          sessions={[]}
          connectionStatus="connected"
          sendMessage={(msg) => { sentMessages.push(msg) }}
          subscribe={() => () => {}}
          onClose={() => {}}
          onSelectSession={() => {}}
          onKillSession={() => {}}
          onRenameSession={() => {}}
          onResumeSession={(sessionId) => {
            resumeCalls.push(sessionId)
          }}
        />,
        {
          createNodeMock,
        }
      )
    })

    const html = JSON.stringify(renderer.toJSON())
    expect(html).toContain('Hibernating')
    expect(html).toContain('Wake')
    expect(
      sentMessages.some(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          (message as { type?: string }).type === 'terminal-attach'
      )
    ).toBe(false)

    const wakeButton = renderer.root.findAllByType('button').find(
      (button) => button.props.children === 'Wake'
    )
    if (!wakeButton) {
      throw new Error('Expected wake button')
    }

    act(() => {
      wakeButton.props.onClick()
    })

    expect(resumeCalls).toEqual([hibernatingSession.sessionId])

    act(() => {
      renderer.unmount()
    })
  })
})
