import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { MonitorHostState, SystemMetrics } from '@shared/types'

await import('../i18n/index')
const { default: PhoneSessionFooter } = await import('../components/phone/PhoneSessionFooter')
const { alertHostsFirst } = await import('../lib/monitorHosts')
const { useHostMetricsStore } = await import('../stores/hostMetricsStore')
const { useMonitorPrefsStore, DEFAULT_MONITOR_PREFS } = await import('../stores/monitorPrefsStore')
const { useWorkspaceStore } = await import('../stores/workspaceStore')

const host = (id: string, status: MonitorHostState['status'] = 'ok'): MonitorHostState => ({
  id,
  name: id,
  target: id,
  port: 22,
  source: 'manual' as MonitorHostState['source'],
  status,
})
const sample = (percent: number): SystemMetrics => ({
  sampledAt: 1,
  cpu: { percent, cores: 4, load: [1, 1, 1] },
  memory: null,
  disks: [],
})

const mounted: TestRenderer.ReactTestRenderer[] = []

function reset() {
  useHostMetricsStore.setState({ hosts: [], metrics: {}, samples: {} })
  useMonitorPrefsStore.setState(DEFAULT_MONITOR_PREFS)
  useWorkspaceStore.setState({ sidebarView: 'sessions', sidebarCollapsed: false })
}
beforeAll(reset)
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
  reset()
})
afterAll(reset)

describe('alertHostsFirst', () => {
  test('puts offline or high first, then warning, then the rest, each in the usual order', () => {
    const hosts = ['a', 'b', 'c', 'd', 'e'].map((id) => host(id, id === 'e' ? 'error' : 'ok'))
    const metrics = { a: sample(10), b: sample(80), c: sample(96), d: sample(20) }
    expect(alertHostsFirst(['a', 'b', 'c', 'd', 'e'], hosts, metrics)).toEqual(['c', 'e', 'b', 'a', 'd'])
  })
})

describe('PhoneSessionFooter', () => {
  test('shows two machines, the alerting one first; a tap opens its charts', () => {
    useHostMetricsStore.setState({
      hosts: [host('local'), host('b'), host('c')],
      metrics: { local: sample(10), b: sample(10), c: sample(96) },
    })
    const onNewChat = mock(() => {})
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<PhoneSessionFooter selectedSession={null} onNewChat={onNewChat} />)
    })
    mounted.push(renderer)
    const buttons = (): ReactTestInstance[] =>
      renderer.root.findAll((node) => node.type === 'button' && String(node.props['data-testid']).startsWith('phone-host-'))
    expect(buttons().map((node) => node.props['data-testid'])).toEqual(['phone-host-c', 'phone-host-local'])

    act(() => buttons()[0]!.props.onClick())
    expect(useMonitorPrefsStore.getState()).toMatchObject({ layout: 'chart', chartHostId: 'c' })
    expect(useWorkspaceStore.getState().sidebarView).toBe('monitor')

    act(() => renderer.root.findByProps({ 'data-testid': 'phone-new-chat' }).props.onClick())
    expect(onNewChat).toHaveBeenCalledTimes(1)
  })
})
