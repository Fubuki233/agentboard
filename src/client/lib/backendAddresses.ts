import { safeStorage } from '../utils/storage'

export const MAX_BACKEND_ADDRESSES = 2
// A manual pick crosses origins (each address has its own localStorage), so the
// choice travels as a query flag and is persisted by the destination origin.
export const MANUAL_BACKEND_PARAM = 'backend'
const MANUAL_BACKEND_VALUE = 'manual'
export const MANUAL_BACKEND_STORAGE_KEY = 'agentboard-backend-manual'
// Public HTTPS endpoints can spend several seconds on DNS, TLS, and a reverse proxy
// before the health response arrives, especially on mobile networks.
export const BACKEND_PROBE_TIMEOUT_MS = 8_000

export interface BackendProbeResult {
  address: string
  latencyMs: number | null
  reachable: boolean
}

interface BackendAddressesResponse {
  addresses?: unknown
}

interface ProbeOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

function currentOrigin(): string | null {
  if (typeof window === 'undefined') return null
  if (window.location.origin && window.location.origin !== 'null') {
    return window.location.origin
  }
  return window.location.protocol && window.location.host
    ? `${window.location.protocol}//${window.location.host}`
    : null
}

export function normalizeBackendAddresses(values: unknown): string[] {
  if (!Array.isArray(values)) return []
  return values
    .map((value) => {
      if (typeof value !== 'string') return null
      try {
        const url = new URL(value)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
        url.username = ''
        url.password = ''
        url.search = ''
        url.hash = ''
        url.pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
        return url.toString().replace(/\/$/, '')
      } catch {
        return null
      }
    })
    .filter((value): value is string => value !== null)
    .filter((value, index, addresses) => addresses.indexOf(value) === index)
    .slice(0, MAX_BACKEND_ADDRESSES)
}

function nativeBackendAddresses(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const bridge = window.ReactNativeWebView as (typeof window.ReactNativeWebView & {
      getServerAddresses?: () => string
    }) | undefined
    const rawAddresses = bridge?.getServerAddresses?.()
    if (!rawAddresses) return []
    return normalizeBackendAddresses(JSON.parse(rawAddresses))
  } catch {
    return []
  }
}

export async function getBackendAddresses(
  fetchImpl: typeof fetch = fetch
): Promise<string[]> {
  const nativeAddresses = nativeBackendAddresses()
  if (nativeAddresses.length > 0) return nativeAddresses

  try {
    const response = await fetchImpl('/api/backend-addresses', {
      cache: 'no-store',
      credentials: 'same-origin',
    })
    if (response.ok) {
      const body = await response.json() as BackendAddressesResponse
      const configured = normalizeBackendAddresses(body.addresses)
      if (configured.length > 0) return configured
    }
  } catch {
    // The current origin remains a usable fallback when configuration cannot load.
  }

  const origin = currentOrigin()
  return origin ? [origin] : []
}

async function probeBackendAddress(
  address: string,
  options: Required<ProbeOptions>
): Promise<BackendProbeResult> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs)
  const startedAt = options.now()

  try {
    const fetchImpl = options.fetchImpl
    const response = await fetchImpl(`${address}/api/health`, {
      cache: 'no-store',
      credentials: 'omit',
      mode: 'cors',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return {
      address,
      latencyMs: Math.max(1, Math.round(options.now() - startedAt)),
      reachable: true,
    }
  } catch {
    return { address, latencyMs: null, reachable: false }
  } finally {
    clearTimeout(timeout)
  }
}

export async function probeBackendAddresses(
  addresses: string[],
  options: ProbeOptions = {}
): Promise<BackendProbeResult[]> {
  const resolvedOptions: Required<ProbeOptions> = {
    fetchImpl: options.fetchImpl ?? fetch,
    now: options.now ?? (() => performance.now()),
    timeoutMs: options.timeoutMs ?? BACKEND_PROBE_TIMEOUT_MS,
  }
  return Promise.all(
    normalizeBackendAddresses(addresses).map((address) =>
      probeBackendAddress(address, resolvedOptions)
    )
  )
}

export function fastestBackend(
  results: BackendProbeResult[]
): BackendProbeResult | null {
  return results.reduce<BackendProbeResult | null>((fastest, result) => {
    if (!result.reachable || result.latencyMs === null) return fastest
    if (!fastest || fastest.latencyMs === null || result.latencyMs < fastest.latencyMs) {
      return result
    }
    return fastest
  }, null)
}

export async function selectFastestBackend(): Promise<BackendProbeResult | null> {
  const addresses = await getBackendAddresses()
  return fastestBackend(await probeBackendAddresses(addresses))
}

export function isBackendManuallySelected(): boolean {
  return safeStorage.getItem(MANUAL_BACKEND_STORAGE_KEY) === '1'
}

export function clearManualBackendSelection(): void {
  safeStorage.removeItem(MANUAL_BACKEND_STORAGE_KEY)
}

/** Persist a manual pick handed over by navigateToBackend and drop the flag from the URL. */
export function adoptManualBackendSelection(): void {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    if (url.searchParams.get(MANUAL_BACKEND_PARAM) !== MANUAL_BACKEND_VALUE) return
    safeStorage.setItem(MANUAL_BACKEND_STORAGE_KEY, '1')
    url.searchParams.delete(MANUAL_BACKEND_PARAM)
    window.history.replaceState(window.history.state, '', url.toString())
  } catch {
    // A malformed location leaves automatic selection in place.
  }
}

/** Backend to sign in on: the current one after a manual pick, otherwise the fastest. */
export async function selectLoginBackend(): Promise<BackendProbeResult | null> {
  const origin = currentOrigin()
  if (isBackendManuallySelected() && origin) {
    return { address: origin, latencyMs: null, reachable: true }
  }
  return selectFastestBackend()
}

export function isCurrentBackend(address: string): boolean {
  const origin = currentOrigin()
  if (!origin) return false
  try {
    return new URL(address).origin === new URL(origin).origin
  } catch {
    return false
  }
}

export function navigateToBackend(address: string): void {
  if (typeof window === 'undefined' || isCurrentBackend(address)) return
  const url = new URL(address)
  // Land on the app directory itself: the proxy's /agentboard -> /agentboard/
  // redirect drops the query string, and with it the manual flag.
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  url.searchParams.set(MANUAL_BACKEND_PARAM, MANUAL_BACKEND_VALUE)
  // This origin also counts as manually chosen should the user come back to it.
  safeStorage.setItem(MANUAL_BACKEND_STORAGE_KEY, '1')
  window.location.assign(url.toString())
}

export function submitLoginToBackend(
  address: string,
  credentials: { username: string; password: string }
): void {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = `${address}/api/auth/login`

  for (const [name, value] of Object.entries(credentials)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = name
    input.value = value
    form.appendChild(input)
  }

  document.body.appendChild(form)
  form.submit()
}
