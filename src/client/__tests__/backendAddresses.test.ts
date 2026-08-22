import { afterEach, describe, expect, test } from 'bun:test'
import {
  BACKEND_PROBE_TIMEOUT_MS,
  fastestBackend,
  getBackendAddresses,
  normalizeBackendAddresses,
  probeBackendAddresses,
} from '../lib/backendAddresses'

const globalAny = globalThis as typeof globalThis & { window?: Window & typeof globalThis }
const originalWindow = globalAny.window

afterEach(() => {
  globalAny.window = originalWindow
})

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
})
