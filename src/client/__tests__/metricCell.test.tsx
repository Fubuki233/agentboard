import { describe, expect, test } from 'bun:test'
import type { ReactElement } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import MetricCell, { HISTOGRAM_BARS } from '../components/monitor/MetricCell'

function render(element: ReactElement) {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(element)
  })
  return renderer!
}

/** Host elements only (div, rect, ...), so a composite passing the same testid is not counted twice. */
function hostNodes(root: ReactTestInstance, testId: string): ReactTestInstance[] {
  return root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)
}

function textOf(node: ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap((child) => child.children.filter((value): value is string => typeof value === 'string'))
    .join('')
}

function cell(overrides: Partial<Parameters<typeof MetricCell>[0]> = {}) {
  return render(
    <MetricCell
      metricKey="cpu"
      name="CPU"
      percent={50}
      label="50%"
      history={[10, 20, 30, 40]}
      density="compact"
      {...overrides}
    />
  )
}

describe('MetricCell value visibility', () => {
  test('compact hides the value below 80 percent', () => {
    const renderer = cell({ percent: 79, label: '79%' })
    expect(hostNodes(renderer.root, 'metric-value')).toHaveLength(0)
  })

  test('compact keeps an empty slot of the value width while hidden, so the cell width is stable', () => {
    const hidden = hostNodes(cell({ percent: 79, label: '79%' }).root, 'metric-value-slot')
    const shown = hostNodes(cell({ percent: 81, label: '81%' }).root, 'metric-value')
    expect(hidden).toHaveLength(1)
    expect(textOf(hidden[0]!)).toBe('')
    expect(hidden[0]!.props.className).toContain('min-w-[2.6em]')
    expect(shown[0]!.props.className).toContain('min-w-[2.6em]')
  })

  test('a shown value leaves no placeholder slot', () => {
    expect(hostNodes(cell({ percent: 90, label: '90%' }).root, 'metric-value-slot')).toHaveLength(0)
  })

  test('compact shows the value at 80 percent', () => {
    const renderer = cell({ percent: 80, label: '80%' })
    const values = hostNodes(renderer.root, 'metric-value')
    expect(values).toHaveLength(1)
    expect(textOf(values[0]!)).toContain('80%')
  })

  test('compact shows the value above 80 percent', () => {
    const renderer = cell({ percent: 97, label: '97%' })
    expect(hostNodes(renderer.root, 'metric-value')).toHaveLength(1)
  })

  test('standard always shows the value, even when low', () => {
    const renderer = cell({ density: 'standard', percent: 10, label: '10%' })
    const values = hostNodes(renderer.root, 'metric-value')
    expect(values).toHaveLength(1)
    expect(textOf(values[0]!)).toContain('10%')
  })
})

describe('MetricCell structure', () => {
  test('renders the cell root and the icon for its key', () => {
    const renderer = cell({ metricKey: 'gpuTemp', percent: 10, label: '40°' })
    expect(hostNodes(renderer.root, 'metric-cell-gpuTemp')).toHaveLength(1)
    expect(hostNodes(renderer.root, 'metric-icon-gpuTemp')).toHaveLength(1)
  })

  test('renders one metric-bar per history value', () => {
    const renderer = cell({ history: [5, 10, 15, 20, 25] })
    expect(hostNodes(renderer.root, 'metric-histogram')).toHaveLength(1)
    expect(hostNodes(renderer.root, 'metric-bar')).toHaveLength(5)
  })

  test('renders at most HISTOGRAM_BARS (14) of the most recent values', () => {
    expect(HISTOGRAM_BARS).toBe(14)
    const history = Array.from({ length: 20 }, (_, i) => i)
    const renderer = cell({ history })
    expect(hostNodes(renderer.root, 'metric-bar')).toHaveLength(14)
  })

  test('renders no metric-bar for an empty history', () => {
    const renderer = cell({ history: [] })
    expect(hostNodes(renderer.root, 'metric-bar')).toHaveLength(0)
  })

  test('renders one metric-gpu-bar per GPU when there are several GPUs', () => {
    const renderer = cell({ metricKey: 'gpu', percent: 50, label: '50%', perGpu: [10, 50, 90] })
    expect(hostNodes(renderer.root, 'metric-gpu-bar')).toHaveLength(3)
  })

  test('a single GPU uses the time histogram, not metric-gpu-bar', () => {
    const renderer = cell({ metricKey: 'gpu', percent: 50, label: '50%', perGpu: [50], history: [1, 2, 3] })
    expect(hostNodes(renderer.root, 'metric-gpu-bar')).toHaveLength(0)
    expect(hostNodes(renderer.root, 'metric-bar')).toHaveLength(3)
  })

  test('renders no metric-gpu-bar when perGpu is absent', () => {
    const renderer = cell({ metricKey: 'gpu', percent: 50, label: '50%' })
    expect(hostNodes(renderer.root, 'metric-gpu-bar')).toHaveLength(0)
  })

  test('title attribute is "<name>: <label>"', () => {
    const renderer = cell({ name: 'CPU', percent: 42, label: '42%' })
    const titled = renderer.root.findAll((node) => node.props.title === 'CPU: 42%')
    expect(titled.length).toBeGreaterThan(0)
  })
})
