import { afterEach, describe, expect, test } from 'bun:test'
import {
  adoptManualBackendSelection,
  BACKEND_PROBE_TIMEOUT_MS,
  clearManualBackendSelection,
  fastestBackend,
  getBackendAddresses,
  isBackendManuallySelected,
  navigateToBackend,
  normalizeBackendAddresses,
  probeBackendAddresses,
  selectLoginBackend,
} from '../lib/backendAddresses'

const globalAny = globalThis as typeof globalThis & { window?: Window & typeof globalThis }
const originalWindow = globalAny.window
const originalFetch = globalThis.fetch

afterEach(() => {
  globalAny.window = originalWindow
  globalThis.fetch = originalFetch
  clearManualBackendSelection()
})

function installWindow(href: string) {
  const assigned: string[] = []
  const replaced: string[] = []
  const url = new URL(href)
  globalAny.window = {
    location: {
      href,
      origin: url.origin,
      assign: (next: string) => assigned.push(next),
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, next: string) => replaced.push(next),
    },
  } as unknown as Window & typeof globalThis
  return { assigned, replaced }
}

// Two reachable backends where https://two.example answers first.
function installTwoBackends() {
  const bridge = {
    postMessage: () => {},
    getServerAddresses: () => JSON.stringify(['https://one.example', 'https://two.example']),
  }
  ;(globalAny.window as unknown as { ReactNativeWebView: typeof bridge }).ReactNativeWebView = bridge
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).startsWith('https://one.example')) {
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    return new Response('{}', { status: 200 })
  }) as typeof fetch
}

describe('backend addresses', () => {
  test('allows enough time for public HTTPS probes', () => {
    expect(BACKEND_PROBE_TIMEOUT_MS).toBe(8_000)
  })

  test('normalizes, deduplicates, and limits configured addresses to two', () => {
    expect(normalizeBackendAddresses([
      ' https://one.example/ ',
      'https://one.example',
      'javascript:alert(1)',
      'http://two.example/path/',
      'https://three.example',
    ])).toEqual([
      'https://one.example',
      'http://two.example/path',
    ])
  })

  test('prefers fixed addresses exposed by the native WebView bridge', async () => {
    globalAny.window = {
      ReactNativeWebView: {
        postMessage: () => {},
        getServerAddresses: () => JSON.stringify([
          'http://192.0.2.10:4040',
          'https://console.example.com',
        ]),
      },
      location: {
        origin: 'http://current.example',
      },
    } as unknown as Window & typeof globalThis
    let fetchCalls = 0

    const addresses = await getBackendAddresses((async () => {
      fetchCalls += 1
      return new Response(null, { status: 500 })
    }) as unknown as typeof fetch)

    expect(addresses).toEqual([
      'http://192.0.2.10:4040',
      'https://console.example.com',
    ])
    expect(fetchCalls).toBe(0)
  })

  test('probes candidates in parallel and selects the lowest latency response', async () => {
    let clock = 0
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      clock += url.startsWith('https://one.example') ? 20 : 5
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch

    const results = await probeBackendAddresses([
      'https://one.example',
      'https://two.example',
    ], {
      fetchImpl,
      now: () => clock,
      timeoutMs: 100,
    })

    expect(results.map((result) => result.reachable)).toEqual([true, true])
    expect(fastestBackend(results)?.address).toBe('https://two.example')
  })

  test('marks failed health checks unavailable', async () => {
    const results = await probeBackendAddresses(['https://offline.example'], {
      fetchImpl: (async () => {
        throw new Error('offline')
      }) as unknown as typeof fetch,
      now: () => 0,
      timeoutMs: 100,
    })

    expect(results).toEqual([{
      address: 'https://offline.example',
      latencyMs: null,
      reachable: false,
    }])
    expect(fastestBackend(results)).toBeNull()
  })

  test('signs in on the fastest backend while no address was picked manually', async () => {
    installWindow('https://one.example/')
    installTwoBackends()

    expect(isBackendManuallySelected()).toBe(false)
    expect((await selectLoginBackend())?.address).toBe('https://two.example')
  })

  test('a manual pick hands the choice to the target address', () => {
    const { assigned } = installWindow('https://one.example/')

    navigateToBackend('https://two.example/agentboard')

    expect(assigned).toEqual(['https://two.example/agentboard/?backend=manual'])
    expect(isBackendManuallySelected()).toBe(true)
  })

  test('the target address persists the manual pick and cleans the URL', () => {
    const { replaced } = installWindow('https://two.example/agentboard?backend=manual&x=1#top')

    adoptManualBackendSelection()

    expect(isBackendManuallySelected()).toBe(true)
    expect(replaced).toEqual(['https://two.example/agentboard?x=1#top'])
  })

  test('ignores URLs without the manual flag', () => {
    const { replaced } = installWindow('https://two.example/?backend=other')

    adoptManualBackendSelection()

    expect(isBackendManuallySelected()).toBe(false)
    expect(replaced).toEqual([])
  })

  test('after a manual pick, sign-in stays on the current address even if another is faster', async () => {
    installWindow('https://one.example/?backend=manual')
    installTwoBackends()
    let probes = 0
    const fetchImpl = globalThis.fetch
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      probes += 1
      return fetchImpl(...args)
    }) as typeof fetch

    adoptManualBackendSelection()

    expect((await selectLoginBackend())?.address).toBe('https://one.example')
    expect(probes).toBe(0)
  })

  test('restoring automatic selection picks the fastest backend again', async () => {
    installWindow('https://one.example/?backend=manual')
    installTwoBackends()
    adoptManualBackendSelection()

    clearManualBackendSelection()

    expect(isBackendManuallySelected()).toBe(false)
    expect((await selectLoginBackend())?.address).toBe('https://two.example')
  })
})
