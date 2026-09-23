export function resolveAppBasePath(baseUrl: string, locationHref?: string): string {
  const configuredBaseUrl = baseUrl || '/'

  if (configuredBaseUrl.startsWith('.')) {
    if (!locationHref) return ''
    const pathname = new URL(configuredBaseUrl, locationHref).pathname
    return pathname === '/' ? '' : pathname.replace(/\/+$/, '')
  }

  const pathname = new URL(configuredBaseUrl, 'http://agentboard.local').pathname
  return pathname === '/' ? '' : pathname.replace(/\/+$/, '')
}

export const appBasePath = resolveAppBasePath(
  import.meta.env.BASE_URL || '/',
  globalThis.location?.href
)

export function resolveAppPath(basePath: string, path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) return path
  if (!basePath || path === basePath || path.startsWith(`${basePath}/`)) return path
  return `${basePath}${path}`
}

export function appPath(path: string): string {
  return resolveAppPath(appBasePath, path)
}

export function installBasePathFetch(): void {
  if (!appBasePath) return

  const originalFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const resolvedInput = typeof input === 'string' ? appPath(input) : input
    return originalFetch(resolvedInput, init)
  }) as typeof globalThis.fetch
}
