import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: PhoneDrawer } = await import('../components/phone/PhoneDrawer')
const { useWorkspaceStore } = await import('../stores/workspaceStore')
const { usePortForwardStore } = await import('../stores/portForwardStore')

const originals = ['window', 'document', 'navigator'].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
)
function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

const keyHandlers = new Map<string, (event: unknown) => void>()
const touchHandlers = new Map<string, (event: unknown) => void>()
const previousFocus = { focus: mock(() => {}) }
const drawerNode = {
  focus: mock(() => {}),
  addEventListener: (name: string, handler: (event: unknown) => void) => touchHandlers.set(name, handler),
  removeEventListener: (name: string) => touchHandlers.delete(name),
}
/** The drawer itself, and whatever lies over it. */
let openDialogs: unknown[] = [drawerNode]
const mounted: TestRenderer.ReactTestRenderer[] = []

beforeAll(async () => {
  await i18n.changeLanguage('en')
  define('window', {
    location: new URL('http://localhost:4040/'),
    matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: (name: string, handler: (event: unknown) => void) => keyHandlers.set(name, handler),
    removeEventListener: (name: string) => keyHandlers.delete(name),
  })
  define('document', {
    activeElement: previousFocus,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: () => openDialogs,
  })
  define('navigator', {})
})
beforeEach(() => {
  previousFocus.focus.mockClear()
  drawerNode.focus.mockClear()
  useWorkspaceStore.setState({ sidebarView: 'sessions', sidebarCollapsed: false })
  usePortForwardStore.setState({
    hasLoaded: true,
    loading: false,
    error: null,
    ports: [
      {
        port: 5173,
        label: 'web',
        protocol: 'http',
        rewriteHost: true,
        forwarded: true,
        listening: true,
        sessionId: 's1',
        sessionName: 'alpha',
      },
    ],
  })
})
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
})
afterAll(() => {
  usePortForwardStore.getState().reset()
  useWorkspaceStore.setState({ sidebarView: 'sessions', sidebarCollapsed: false })
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete (globalThis as unknown as Record<string, unknown>)[name]
  }
})

function setup() {
  const spies = {
    onClose: mock(() => {}),
    onSelectSession: mock((_id: string) => {}),
    onNewChat: mock(() => {}),
    onToggleTerminal: mock(() => {}),
    onOpenSettings: mock(() => {}),
  }
  const element = (isOpen: boolean) => (
    <PhoneDrawer
      isOpen={isOpen}
      sessions={[]}
      selectedSession={null}
      sessionList={<div data-testid="the-session-list" />}
      explorerSession={null}
      systemUser="zyh"
      terminalOpen={false}
      account={{ connectionStatus: 'connected', userName: 'operator', tailscaleIp: null }}
      {...spies}
    />
  )
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(element(true), {
      createNodeMock: (node) => ((node.props as { role?: string }).role === 'dialog' ? drawerNode : null),
    })
  })
  mounted.push(renderer)
  const find = (testId: string): ReactTestInstance[] =>
    renderer.root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)
  const tap = (testId: string) => act(() => find(testId)[0]!.props.onClick())
  const setOpen = (isOpen: boolean) => act(() => renderer.update(element(isOpen)))
  return { ...spies, find, tap, setOpen }
}

describe('PhoneDrawer', () => {
  test('another view switches the panel and the open view closes, even with the desktop sidebar collapsed', () => {
    useWorkspaceStore.setState({ sidebarCollapsed: true })
    const { find, tap, onClose } = setup()
    expect(find('the-session-list')).toHaveLength(1)
    expect(find('activity-sessions')[0]!.props['aria-pressed']).toBe(true)

    tap('activity-ports')
    expect(find('ports-panel')).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()

    tap('activity-ports')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('Escape, the backdrop and a left swipe close it; a short or vertical drag does not', () => {
    const { tap, onClose } = setup()
    const swipe = (toX: number, toY: number) =>
      act(() => {
        touchHandlers.get('touchstart')!({ touches: [{ clientX: 200, clientY: 100 }] })
        touchHandlers.get('touchend')!({ changedTouches: [{ clientX: toX, clientY: toY }] })
      })
    swipe(170, 100)
    swipe(130, 300)
    expect(onClose).not.toHaveBeenCalled()
    swipe(80, 110)
    expect(onClose).toHaveBeenCalledTimes(1)
    const escape = () => act(() => keyHandlers.get('keydown')!({ key: 'Escape', preventDefault: () => {} }))
    openDialogs = [drawerNode, {}]
    escape()
    expect(onClose).toHaveBeenCalledTimes(1)
    openDialogs = [drawerNode]
    escape()
    expect(onClose).toHaveBeenCalledTimes(2)
    tap('phone-drawer-backdrop')
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  test('focus moves into the drawer and returns when it closes', () => {
    const { setOpen } = setup()
    expect(drawerNode.focus).toHaveBeenCalledTimes(1)
    expect(previousFocus.focus).not.toHaveBeenCalled()
    setOpen(false)
    expect(previousFocus.focus).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['phone-new-chat', 'onNewChat'],
    ['activity-settings', 'onOpenSettings'],
    ['toggle-bottom-terminal', 'onToggleTerminal'],
  ] as const)('%s closes the drawer', (testId, callback) => {
    const spies = setup()
    spies.tap(testId)
    expect(spies.onClose).toHaveBeenCalledTimes(1)
    expect(spies[callback]).toHaveBeenCalledTimes(1)
  })

  test("picking a port's session closes the drawer", () => {
    const { tap, onClose, onSelectSession } = setup()
    tap('activity-ports')
    tap('port-toggle-5173')
    tap('port-session-5173')
    expect(onSelectSession).toHaveBeenCalledWith('s1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
