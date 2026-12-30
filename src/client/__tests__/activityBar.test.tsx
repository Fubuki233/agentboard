import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ComponentProps } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { MonitorHostState, SystemMetrics } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: ActivityBar } = await import('../components/ActivityBar')
const { SIDEBAR_VIEWS } = await import('../stores/workspaceStore')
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

function render(props: Partial<ComponentProps<typeof ActivityBar>> = {}) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <ActivityBar
        openView="sessions"
        onSelectView={() => {}}
        terminalOpen={false}
        attentionCount={0}
        onOpenSettings={() => {}}
        account={{ connectionStatus: 'connected', userName: 'operator', tailscaleIp: null }}
        {...props}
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
  test('aria-pressed follows openView and a click reports the view', () => {
    const onSelectView = mock((_view: string) => {})
    const root = render({ openView: 'ports', onSelectView })
    expect(pressed(root)).toEqual([false, false, true, false, false])
    act(() => find(root, 'activity-files')[0]!.props.onClick())
    expect(onSelectView).toHaveBeenCalledWith('files')
    expect(pressed(render({ openView: null }))).toEqual([false, false, false, false, false])
  })

  test('the attention badge shows the count and is absent at 0', () => {
    expect(find(render({ attentionCount: 3 }), 'activity-attention-count')[0]!.children).toEqual(['3'])
    expect(find(render(), 'activity-attention-count')).toHaveLength(0)
  })

  test('the terminal item exists only with onToggleTerminal', () => {
    expect(find(render(), 'toggle-bottom-terminal')).toHaveLength(0)
    expect(find(render({ onToggleTerminal: () => {} }), 'toggle-bottom-terminal')).toHaveLength(1)
  })

  test('the monitor button never shows an alert dot and renders live local CPU gauge when available', () => {
    // Before metrics arrive: fallback icon without CPU gauge or alert dot
    const emptyRoot = render()
    expect(find(emptyRoot, 'activity-monitor-dot')).toHaveLength(0)
    expect(find(emptyRoot, 'activity-monitor-cpu')).toHaveLength(0)

    // Normal local CPU reading: shows percentage inside button, no alert dot
    useHostMetricsStore.setState({ hosts: [HOST], metrics: { local: sample(24) }, samples: { local: [sample(18), sample(24)] } })
    const normalRoot = render()
    expect(find(normalRoot, 'activity-monitor-dot')).toHaveLength(0)
    expect(find(normalRoot, 'activity-monitor-cpu')[0]!.children).toEqual(['24', '%'])
    expect(find(normalRoot, 'activity-monitor')[0]!.props.title).toContain('CPU 24%')

    // High CPU or offline host: still never shows an alert dot, turns gauge reading danger tone
    useHostMetricsStore.setState({ hosts: [HOST], metrics: { local: sample(96) }, samples: { local: [sample(96)] } })
    const highRoot = render()
    expect(find(highRoot, 'activity-monitor-dot')).toHaveLength(0)
    const highCpu = find(highRoot, 'activity-monitor-cpu')[0]!
    expect(highCpu.children).toEqual(['96', '%'])
    expect(String(highCpu.props.className)).toContain('text-danger')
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
