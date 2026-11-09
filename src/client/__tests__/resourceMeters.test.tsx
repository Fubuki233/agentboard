import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { ReactElement } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { SystemMetrics } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: ResourceMeters, ResourceLine } = await import('../components/ResourceMeters')
const { useSystemMetricsStore } = await import('../stores/systemMetricsStore')

const GB = 1024 ** 3

const sample: SystemMetrics = {
  sampledAt: 1,
  cpu: { percent: 42, cores: 8, load: [1, 1, 1] },
  memory: {
    totalBytes: 16 * GB,
    usedBytes: 8 * GB,
    availableBytes: 8 * GB,
    cacheBytes: GB,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  },
  disks: [{ mount: '/', totalBytes: 100 * GB, usedBytes: 25 * GB }],
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useSystemMetricsStore.setState({ metrics: null, cpuHistory: [] })
})

function textOf(node: ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap((child) => child.children.filter((value): value is string => typeof value === 'string'))
    .join('|')
}

function byTestId(root: ReactTestInstance, id: string): ReactTestInstance | undefined {
  return root.findAll((node) => node.props['data-testid'] === id)[0]
}

function render(element: ReactElement) {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(element)
  })
  return renderer!
}

describe('ResourceMeters', () => {
  test('renders the root and three meter buttons', () => {
    const renderer = render(<ResourceMeters />)
    expect(byTestId(renderer.root, 'resource-meters')).toBeDefined()
    for (const id of ['resource-meter-cpu', 'resource-meter-memory', 'resource-meter-disk']) {
      expect(byTestId(renderer.root, id)?.type).toBe('button')
    }
    act(() => renderer.unmount())
  })

  test('shows -- in every meter before any sample arrives', () => {
    const renderer = render(<ResourceMeters />)
    for (const id of ['resource-meter-cpu', 'resource-meter-memory', 'resource-meter-disk']) {
      expect(textOf(byTestId(renderer.root, id)!)).toContain('--')
    }
    act(() => renderer.unmount())
  })

  test('shows the cpu percent, memory percent and disk percent once sampled', () => {
    useSystemMetricsStore.getState().apply(sample)
    const renderer = render(<ResourceMeters />)
    expect(textOf(byTestId(renderer.root, 'resource-meter-cpu')!)).toContain('42')
    expect(textOf(byTestId(renderer.root, 'resource-meter-memory')!)).toContain('50')
    expect(textOf(byTestId(renderer.root, 'resource-meter-disk')!)).toContain('25')
    act(() => renderer.unmount())
  })
})

describe('ResourceLine', () => {
  test('renders a text-only line with the resource-line test id', () => {
    useSystemMetricsStore.getState().apply(sample)
    const renderer = render(<ResourceLine />)
    const line = byTestId(renderer.root, 'resource-line')
    expect(line).toBeDefined()
    expect(textOf(line!)).toContain('42')
    expect(line!.findAll((node) => node.type === 'button')).toHaveLength(0)
    act(() => renderer.unmount())
  })
})

// Popover open and close (portal to document.body, outside click, Escape) needs a real DOM.
// It is covered in browser verification, not here.
