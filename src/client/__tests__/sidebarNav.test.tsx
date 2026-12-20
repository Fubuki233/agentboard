import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { SidebarNav, SidebarFooter } = await import('../components/SidebarNav')
const { useWorkspaceStore } = await import('../stores/workspaceStore')
const { useThemeStore } = await import('../stores/themeStore')

const globalAny = globalThis as Record<string, unknown>
const originalWindow = globalAny.window
const originalHTMLInput = globalAny.HTMLInputElement
const originalHTMLTextArea = globalAny.HTMLTextAreaElement
const originalHTMLSelect = globalAny.HTMLSelectElement

class HTMLInputElementMock {}
class HTMLTextAreaElementMock {}
class HTMLSelectElementMock {}

let keydownHandlers: Array<(event: unknown) => void> = []

beforeAll(async () => {
  await i18n.changeLanguage('en')
  globalAny.HTMLInputElement = HTMLInputElementMock
  globalAny.HTMLTextAreaElement = HTMLTextAreaElementMock
  globalAny.HTMLSelectElement = HTMLSelectElementMock
  globalAny.window = {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === 'keydown') keydownHandlers.push(handler)
    },
    removeEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === 'keydown') keydownHandlers = keydownHandlers.filter((h) => h !== handler)
    },
  }
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.HTMLInputElement = originalHTMLInput
  globalAny.HTMLTextAreaElement = originalHTMLTextArea
  globalAny.HTMLSelectElement = originalHTMLSelect
})

const mounted: TestRenderer.ReactTestRenderer[] = []

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    try {
      act(() => {
        renderer.unmount()
      })
    } catch {
      // Already unmounted by the test itself.
    }
  }
})

/** Every text node under a node, so tests can assert on visible labels. */
function allText(node: ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap((child) => child.children.filter((value): value is string => typeof value === 'string'))
    .join('|')
}

beforeEach(() => {
  keydownHandlers = []
  useWorkspaceStore.setState({
    view: 'terminal',
    panes: [],
    sidebarCollapsed: false,
    mobileBoardOpen: false,
  })
  useThemeStore.setState({ theme: 'dark' })
})

function renderNav(shortcutsEnabled = true, onNewChat?: () => void) {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <SidebarNav shortcutsEnabled={shortcutsEnabled} onNewChat={onNewChat} />
    )
  })
  mounted.push(renderer!)
  return renderer!.root
}

function press(key: string, options: Record<string, unknown> = {}) {
  const event = {
    key,
    target: {},
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault: () => {},
    ...options,
  }
  act(() => {
    for (const handler of keydownHandlers) handler(event)
  })
}

describe('SidebarNav view tabs', () => {
  test('renders no legacy board or terminal view tabs', () => {
    const root = renderNav()
    const tabs = root.findAll(
      (node) => node.type === 'button' && typeof node.props['data-testid'] === 'string' && node.props['data-testid'].startsWith('view-tab-')
    )
    expect(tabs).toHaveLength(0)
  })

  test('renders single 新建聊天 button inline when onNewChat is provided and expanded', () => {
    const onNewChat = mock(() => {})
    const root = renderNav(true, onNewChat)
    const btn = root.findByProps({ 'data-testid': 'sidebar-new-chat' })
    expect(allText(btn)).toContain('新建聊天')
    act(() => {
      btn.props.onClick()
    })
    expect(onNewChat).toHaveBeenCalledTimes(1)
  })
})

describe('SidebarNav keyboard shortcuts', () => {
  test('plain k no longer switches to board', () => {
    useWorkspaceStore.setState({ view: 'terminal' })
    renderNav()
    press('k')
    press('K')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('plain a switches to terminal', () => {
    useWorkspaceStore.setState({ view: 'board' })
    renderNav()
    press('a')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('uppercase A switches to terminal', () => {
    useWorkspaceStore.setState({ view: 'board' })
    renderNav()
    press('A')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('plain s no longer changes the view', () => {
    useWorkspaceStore.setState({ view: 'terminal' })
    renderNav()
    press('s')
    press('S')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('other keys do nothing', () => {
    renderNav()
    press('x')
    press('Enter')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test.each([
    ['meta', { metaKey: true }],
    ['ctrl', { ctrlKey: true }],
    ['alt', { altKey: true }],
  ] as const)('ignored while %s is held', (_name, modifier) => {
    useWorkspaceStore.setState({ view: 'terminal' })
    renderNav()
    press('k', modifier)
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test.each([
    ['INPUT', new HTMLInputElementMock()],
    ['TEXTAREA', new HTMLTextAreaElementMock()],
    ['SELECT', new HTMLSelectElementMock()],
    ['contentEditable', { isContentEditable: true }],
  ])('ignored when the target is %s', (_name, target) => {
    useWorkspaceStore.setState({ view: 'terminal' })
    renderNav()
    press('k', { target })
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('ignored when shortcuts are disabled', () => {
    useWorkspaceStore.setState({ view: 'terminal' })
    renderNav(false)
    press('k')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('the listener is removed on unmount', () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined
    act(() => {
      renderer = TestRenderer.create(<SidebarNav shortcutsEnabled />)
    })
    mounted.push(renderer!)
    expect(keydownHandlers).toHaveLength(1)
    act(() => {
      renderer!.unmount()
    })
    expect(keydownHandlers).toHaveLength(0)
  })
})

describe('SidebarNav collapse', () => {
  function toggle(root: ReactTestInstance) {
    return root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'sidebar-toggle')[0]!
  }

  test('the toggle flips sidebarCollapsed', () => {
    const root = renderNav()
    act(() => {
      toggle(root).props.onClick()
    })
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true)
    act(() => {
      toggle(root).props.onClick()
    })
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false)
  })

  test('collapsed hides 新建聊天 label and keeps the collapse toggle', () => {
    useWorkspaceStore.setState({ sidebarCollapsed: true })
    const root = renderNav(true, () => {})
    const text = allText(root)
    expect(text).not.toContain('Board')
    expect(text).not.toContain('Terminals')
    expect(text).not.toContain('新建聊天')
    expect(root.findAllByType('kbd')).toHaveLength(0)
    expect(toggle(root)).toBeDefined()
  })
})

describe('SidebarFooter', () => {
  function renderFooter(onOpenSettings: () => void, onNewSession: () => void) {
    let renderer: TestRenderer.ReactTestRenderer | undefined
    act(() => {
      renderer = TestRenderer.create(
        <SidebarFooter onOpenSettings={onOpenSettings} onNewSession={onNewSession} />
      )
    })
    mounted.push(renderer!)
    return renderer!.root
  }

  test('the settings button calls onOpenSettings', () => {
    const onOpenSettings = mock(() => {})
    const onNewSession = mock(() => {})
    const root = renderFooter(onOpenSettings, onNewSession)
    const settings = root.findAll((node) => node.type === 'button' && node.props['aria-label'] === 'Settings')[0]!
    act(() => {
      settings.props.onClick()
    })
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(onNewSession).not.toHaveBeenCalled()
  })

  test('the new session button calls onNewSession', () => {
    const onOpenSettings = mock(() => {})
    const onNewSession = mock(() => {})
    const root = renderFooter(onOpenSettings, onNewSession)
    const create = root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'sidebar-new-session')[0]!
    act(() => {
      create.props.onClick()
    })
    expect(onNewSession).toHaveBeenCalledTimes(1)
    expect(onOpenSettings).not.toHaveBeenCalled()
  })

  test('the theme toggle flips the theme and its label follows', () => {
    const root = renderFooter(() => {}, () => {})
    const toggle = () =>
      root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'theme-toggle')[0]!
    expect(toggle().props['aria-label']).toBe('Switch to light mode')
    act(() => {
      toggle().props.onClick()
    })
    expect(useThemeStore.getState().theme).toBe('light')
    expect(toggle().props['aria-label']).toBe('Switch to dark mode')
  })
})
