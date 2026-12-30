import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { SeatUsageSummaryResponse } from '@shared/acp'

const globalScope = globalThis as unknown as Record<string, unknown>
const originals = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'fetch',
  'devicePixelRatio',
  'matchMedia',
].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)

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

function defineGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

const storage = createStorage()
defineGlobal('localStorage', storage)
defineGlobal('document', {
  documentElement: { lang: 'en' },
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: () => ({ style: {}, getContext: () => null }),
})
defineGlobal('devicePixelRatio', 1)
defineGlobal('matchMedia', () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
}))
defineGlobal('navigator', { userAgent: 'bun-test', language: 'zh-CN' })
defineGlobal('window', {
  localStorage: storage,
  location: { href: 'http://localhost/' },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  navigator: { language: 'zh-CN' },
})

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: MonitorPanel } = await import('../components/monitor/MonitorPanel')
const { default: SeatUsagePanel } = await import('../components/monitor/SeatUsagePanel')

const mounted: TestRenderer.ReactTestRenderer[] = []

function makeSummary(range: SeatUsageSummaryResponse['range'] = 'cycle'): SeatUsageSummaryResponse {
  return {
    systemUser: 'alice',
    range,
    generatedAt: '2026-12-30T12:00:00.000Z',
    accounts: [
      {
        provider: 'claude',
        accountKey: 'claude:alice@example.com',
        accountLabel: 'alice@example.com',
        plan: 'Max',
        lastSampledAt: '2026-12-30T11:55:00.000Z',
        totalTokens: 15200,
        totalCostAmount: 0.35,
        costCurrency: 'USD',
        totalTurns: 4,
        windows: [
          {
            windowId: 'five_hour',
            windowLabel: '5h',
            currentUsedPercent: 45,
            resetsAt: '2026-12-30T16:00:00.000Z',
            totalAttributedPercent: 30,
            externalPercent: 5,
            remainingPercent: 55,
            segments: [
              {
                slot: 'slot-frontend',
                slotLabel: '前端席位',
                isExternal: false,
                percent: 25,
                turns: 4,
                quotaWeight: 8000,
              },
              {
                slot: '__external__',
                slotLabel: '外部使用',
                isExternal: true,
                percent: 5,
                turns: 0,
                quotaWeight: 0,
              },
            ],
          },
        ],
        seats: [
          {
            slot: 'slot-frontend',
            slotLabel: '前端席位',
            isExternal: false,
            turns: 4,
            inputTokens: 10000,
            outputTokens: 3200,
            cachedReadTokens: 1500,
            cachedWriteTokens: 500,
            totalTokens: 15200,
            costAmount: 0.35,
            costCurrency: 'USD',
            windowPercents: { five_hour: 25 },
            recentAttributions: [
              {
                id: 'attr-1',
                systemUser: 'alice',
                slot: 'slot-frontend',
                slotLabel: '前端席位',
                accountKey: 'claude:alice@example.com',
                accountLabel: 'alice@example.com',
                provider: 'claude',
                windowId: 'five_hour',
                windowLabel: '5h',
                resetsAt: '2026-12-30T16:00:00.000Z',
                deltaPercent: 25,
                method: 'direct',
                weightShare: 1,
                sampleId: 'sample-1',
                periodStart: '2026-12-30T10:00:00.000Z',
                periodEnd: '2026-12-30T11:55:00.000Z',
                createdAt: '2026-12-30T11:55:00.000Z',
              },
            ],
          },
          {
            slot: '__external__',
            slotLabel: '外部使用',
            isExternal: true,
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedReadTokens: 0,
            cachedWriteTokens: 0,
            totalTokens: 0,
            costAmount: null,
            costCurrency: null,
            windowPercents: { five_hour: 5 },
            recentAttributions: [],
          },
        ],
      },
    ],
  }
}

function collectText(node: ReactTestInstance | string): string {
  if (typeof node === 'string') return node
  return node.children.map((child) => collectText(child)).join('')
}

function findByTestId(root: ReactTestInstance, testId: string): ReactTestInstance[] {
  return root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  storage.clear()
})

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount())
  }
})

afterAll(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globalScope[name]
  }
})

describe('AC-5: MonitorPanel & SeatUsagePanel UI', () => {
  test('AC-5a: switches pure-Chinese tabs, applies instant range filters, renders stacked bars, and expands seat attribution history', async () => {
    const fetchCalls: string[] = []
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input)
      fetchCalls.push(url)
      const parsed = new URL(url, 'http://localhost')
      const range = (parsed.searchParams.get('range') || 'cycle') as SeatUsageSummaryResponse['range']
      return new Response(JSON.stringify(makeSummary(range)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    defineGlobal('fetch', fetchMock)

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<MonitorPanel systemUser="alice" />)
    })
    mounted.push(renderer)

    const hostsTab = findByTestId(renderer.root, 'monitor-tab-hosts')[0]!
    const usageTab = findByTestId(renderer.root, 'monitor-tab-usage')[0]!
    expect(collectText(hostsTab).trim()).toBe('主机监控')
    expect(collectText(usageTab).trim()).toBe('席位用量')
    expect(hostsTab.props['aria-selected']).toBe(true)
    expect(usageTab.props['aria-selected']).toBe(false)

    // Switch to 席位用量 tab
    act(() => {
      usageTab.props.onClick()
    })
    await flushEffects()

    expect(fetchCalls.some((u) => u.includes('/api/acp/usage/seats') && u.includes('range=cycle'))).toBe(true)
    expect(findByTestId(renderer.root, 'seat-usage-panel')).toHaveLength(1)
    expect(findByTestId(renderer.root, 'usage-account-claude:alice@example.com')).toHaveLength(1)
    expect(findByTestId(renderer.root, 'quota-window-five_hour')).toHaveLength(1)
    expect(findByTestId(renderer.root, 'quota-segment-slot-frontend')).toHaveLength(1)
    expect(findByTestId(renderer.root, 'quota-segment-__external__')).toHaveLength(1)

    // Instant-apply range buttons
    const rangeExpectations: Array<[SeatUsageSummaryResponse['range'], string]> = [
      ['cycle', '当前周期'],
      ['today', '今日'],
      ['7d', '近 7 天'],
      ['30d', '近 30 天'],
      ['all', '全部'],
    ]
    for (const [id, label] of rangeExpectations) {
      const btn = findByTestId(renderer.root, `usage-range-${id}`)[0]!
      expect(collectText(btn).trim()).toBe(label)
    }

    act(() => {
      findByTestId(renderer.root, 'usage-range-7d')[0]!.props.onClick()
    })
    await flushEffects()
    expect(fetchCalls.some((u) => u.includes('range=7d'))).toBe(true)

    // Click seat row to expand attribution history
    const seatRow = findByTestId(renderer.root, 'seat-usage-row-slot-frontend')[0]!
    const seatButton = seatRow.find((node) => node.type === 'button')
    expect(findByTestId(renderer.root, 'seat-usage-history-slot-frontend')).toHaveLength(0)

    act(() => {
      seatButton.props.onClick()
    })
    const historyBlock = findByTestId(renderer.root, 'seat-usage-history-slot-frontend')[0]!
    expect(collectText(historyBlock)).toContain('5h')
    expect(collectText(historyBlock)).toContain('独占')
    expect(collectText(historyBlock)).toContain('+25%')
  })

  test('AC-5b: rendered MonitorPanel and SeatUsagePanel contain zero middots across populated, expanded, and empty states', async () => {
    const middotPattern = /[·•・]/

    // 1. Populated + expanded state
    defineGlobal(
      'fetch',
      mock(async () =>
        new Response(JSON.stringify(makeSummary('cycle')), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    )

    let populated!: TestRenderer.ReactTestRenderer
    act(() => {
      populated = TestRenderer.create(<MonitorPanel systemUser="alice" />)
    })
    mounted.push(populated)

    act(() => {
      findByTestId(populated.root, 'monitor-tab-usage')[0]!.props.onClick()
    })
    await flushEffects()

    const seatBtn = findByTestId(populated.root, 'seat-usage-row-slot-frontend')[0]!.find(
      (node) => node.type === 'button'
    )
    act(() => {
      seatBtn.props.onClick()
    })

    const populatedText = collectText(populated.root)
    expect(populatedText).not.toMatch(middotPattern)

    // 2. Empty state
    defineGlobal(
      'fetch',
      mock(async () =>
        new Response(
          JSON.stringify({
            systemUser: 'alice',
            range: 'cycle',
            generatedAt: '2026-12-30T12:00:00.000Z',
            accounts: [],
          } satisfies SeatUsageSummaryResponse),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    )

    let emptyRenderer!: TestRenderer.ReactTestRenderer
    act(() => {
      emptyRenderer = TestRenderer.create(<SeatUsagePanel systemUser="alice" />)
    })
    mounted.push(emptyRenderer)
    await flushEffects()

    expect(findByTestId(emptyRenderer.root, 'seat-usage-empty')).toHaveLength(1)
    expect(collectText(emptyRenderer.root)).not.toMatch(middotPattern)
  })
})
