import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { ResourceLine } = await import('../components/ResourceLine')
const { useHostMetricsStore } = await import('../stores/hostMetricsStore')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterAll(() => useHostMetricsStore.setState({ metrics: {} }))

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')
}

describe('ResourceLine', () => {
  test("shows this server's cpu, memory and disk", () => {
    useHostMetricsStore.setState({
      metrics: {
        local: {
          sampledAt: 1,
          cpu: { percent: 42, cores: 8, load: [1, 1, 1] },
          memory: { totalBytes: 100, usedBytes: 63, availableBytes: 37, cacheBytes: 0, swapTotalBytes: 0, swapUsedBytes: 0 },
          disks: [{ mount: '/', totalBytes: 100, usedBytes: 25 }],
        },
      },
    })
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ResourceLine />)
    })
    const text = textOf(renderer.root)
    expect(text).toContain('42%')
    expect(text).toContain('63%')
    expect(text).toContain('25%')
    act(() => renderer.unmount())
  })
})
