import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { MonitorHostState, SystemMetrics } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: ActivityBar } = await import('../components/ActivityBar')
const { useWorkspaceStore, SIDEBAR_VIEWS } = await import('../stores/workspaceStore')
const { useThemeStore } = await import('../stores/themeStore')
const { useHostMetricsStore } = await import('../stores/hostMetricsStore')

const HOST: MonitorHostState = { id: 'local', name: 'this-box', target: 'localhost', port: 0, source: 'local', status: 'ok' }
const sample = (cpuPercent: number): SystemMetrics => ({
  sampledAt: 1,
  cpu: { percent: cpuPercent, cores: 4, load: [1, 1, 1] },
  memory: null,
  disks: [],
})

const initialTheme = useThemeStore.getState().theme
const mounted: TestRenderer.ReactTestRenderer[] = []

function reset() {
  useWorkspaceStore.setState({ sidebarView: 'sessions', sidebarCollapsed: false, bottomTerminalOpen: false })
  useHostMetricsStore.setState({ hosts: [], metrics: {}, samples: {} })
  useThemeStore.setState({ theme: 'dark' })
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(reset)
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
})
afterAll(() => {
  reset()
  useThemeStore.setState({ theme: initialTheme })
})

function render(props: { attentionCount?: number; onToggleTerminal?: () => void; onOpenSettings?: () => void } = {}) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <ActivityBar
        attentionCount={props.attentionCount ?? 0}
        onToggleTerminal={props.onToggleTerminal}
        onOpenSettings={props.onOpenSettings ?? (() => {})}
        account={{ connectionStatus: 'connected', userName: 'operator', tailscaleIp: null }}
      />
    )
  })
  mounted.push(renderer)
  return renderer.root
}

const find = (root: ReactTestInstance, testId: string) =>
  root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)

const pressed = (root: ReactTestInstance) =>
  SIDEBAR_VIEWS.map((view) => find(root, `activity-${view}`)[0]!.props['aria-pressed'])

describe('ActivityBar', () => {
  test('aria-pressed follows the open view and is false for all when collapsed', () => {
    const root = render()
    expect(pressed(root)).toEqual([true, false, false, false])
    act(() => find(root, 'activity-ports')[0]!.props.onClick())
    expect(pressed(root)).toEqual([false, false, true, false])
    act(() => find(root, 'activity-ports')[0]!.props.onClick())
    expect(pressed(root)).toEqual([false, false, false, false])
  })

  test('the attention badge shows the count and is absent at 0', () => {
    expect(find(render({ attentionCount: 3 }), 'activity-attention-count')[0]!.children).toEqual(['3'])
    expect(find(render(), 'activity-attention-count')).toHaveLength(0)
  })

  test('the terminal item exists only with onToggleTerminal', () => {
    expect(find(render(), 'toggle-bottom-terminal')).toHaveLength(0)
    expect(find(render({ onToggleTerminal: () => {} }), 'toggle-bottom-terminal')).toHaveLength(1)
  })

  test('the monitor dot is absent for normal readings', () => {
    useHostMetricsStore.setState({ hosts: [HOST], metrics: { local: sample(20) } })
    expect(find(render(), 'activity-monitor-dot')).toHaveLength(0)
  })

  test.each([
    ['a reading is high', HOST, sample(96)],
    ['a machine is offline', { ...HOST, status: 'error' as const }, sample(20)],
  ])('the monitor dot is present when %s', (_label, host, metrics) => {
    useHostMetricsStore.setState({ hosts: [host], metrics: { local: metrics } })
    expect(find(render(), 'activity-monitor-dot')).toHaveLength(1)
  })

  test('the settings item calls onOpenSettings', () => {
    const onOpenSettings = mock(() => {})
    const root = render({ onOpenSettings })
    act(() => find(root, 'activity-settings')[0]!.props.onClick())
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  test('the theme toggle flips the theme and its label follows', () => {
    const root = render()
    const toggle = () => find(root, 'theme-toggle')[0]!
    expect(toggle().props['aria-label']).toBe('Switch to light mode')
    act(() => toggle().props.onClick())
    expect(useThemeStore.getState().theme).toBe('light')
    expect(toggle().props['aria-label']).toBe('Switch to dark mode')
  })
})
