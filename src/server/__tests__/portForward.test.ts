import { describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ServerWebSocket } from 'bun'
import { Hono } from 'hono'
import type { PortEntry, PortProxyDomainMapping } from '../../shared/portForward'
import type { Session } from '../../shared/types'
import {
  buildPreviewFrameSrc,
  buildPreviewUrls,
  matchPreviewHost,
  parsePortProxyDomains,
  resolvePreviewDomainForHost,
  splitHostHeader,
} from '../portForward/config'
import {
  PREVIEW_AUTH_PATH,
  PREVIEW_COOKIE_NAME,
  createPortForwardProxy,
  isPortProxySocketData,
  relaxFrameAncestorsCsp,
  rewriteUpstreamLocation,
  stripInternalCookies,
  type PortProxySocketData,
  type ProxyServerLike,
} from '../portForward/proxy'
import { registerPortForwardRoutes } from '../portForward/routes'
import {
  createPortScannerHub,
  extractLocalUrlsFromTerminalOutput,
  mergePortEntries,
  parseLsofListening,
  parseProcNetTcp,
  scanLinuxListeningPorts,
  shouldFilterDetectedPort,
  type TmuxPaneOwner,
} from '../portForward/scanner'
import {
  PORT_FORWARD_RULES_KEY,
  createPortForwardStore,
  validatePortRuleInput,
} from '../portForward/store'

function fakeSettings() {
  const map = new Map<string, string>()
  return {
    map,
    getAppSetting: (key: string) => map.get(key) ?? null,
    setAppSetting: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

function mockFetch(
  handler: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return Object.assign(handler, { preconnect: () => {} }) as unknown as typeof fetch
}

describe('AC1: domain mapping parsing and preview host matching', () => {
  test('parsePortProxyDomains parses multi-domain pairs, bare defaults, wildcards, and drops invalid entries', () => {
    const parsed = parsePortProxyDomains(
      'agentboard.example.com=*.p.example.com., *.fallback.dev, 10.0.0.5=ip-preview.local, *=override.dev., bad host=x.com, ok.com=not a domain, =missing.com, ; \n'
    )

    expect(parsed).toEqual([
      { mainHost: 'agentboard.example.com', previewDomain: 'p.example.com' },
      { mainHost: '*', previewDomain: 'override.dev' },
      { mainHost: '10.0.0.5', previewDomain: 'ip-preview.local' },
    ])
    expect(parsePortProxyDomains(undefined)).toEqual([])
    expect(parsePortProxyDomains('')).toEqual([])
  })

  test('matchPreviewHost extracts port and preview domain while rejecting invalid hosts and ports', () => {
    const mappings: PortProxyDomainMapping[] = [
      { mainHost: 'agentboard.example.com', previewDomain: 'p.example.com' },
    ]

    expect(matchPreviewHost('3000.p.example.com:8443', mappings)).toEqual({
      port: 3000,
      previewDomain: 'p.example.com',
      hostname: '3000.p.example.com',
      hostPort: '8443',
    })
    expect(matchPreviewHost('5173.P.EXAMPLE.COM.', mappings)).toEqual({
      port: 5173,
      previewDomain: 'p.example.com',
      hostname: '5173.p.example.com',
      hostPort: '',
    })

    expect(matchPreviewHost('0.p.example.com', mappings)).toBeNull()
    expect(matchPreviewHost('65536.p.example.com', mappings)).toBeNull()
    expect(matchPreviewHost('app.p.example.com', mappings)).toBeNull()
    expect(matchPreviewHost('p.example.com', mappings)).toBeNull()
    expect(matchPreviewHost('3000.other.example.com', mappings)).toBeNull()
    expect(matchPreviewHost('3000.p.example.com', [])).toBeNull()
    expect(splitHostHeader('[::1]:3000')).toEqual({ hostname: '::1', port: '3000' })
  })
})

describe('AC2: preview domain resolution and redirect-safe URL construction', () => {
  const mappings: PortProxyDomainMapping[] = [
    { mainHost: 'board.example.com', previewDomain: 'p1.example.com' },
    { mainHost: '*', previewDomain: 'p-default.example.com' },
  ]

  test('resolvePreviewDomainForHost prefers exact mainHost, falls back to * for non-loopback, and skips loopback unless mapped', () => {
    expect(resolvePreviewDomainForHost('board.example.com:8080', mappings)).toBe('p1.example.com')
    expect(resolvePreviewDomainForHost('other.example.com', mappings)).toBe('p-default.example.com')
    expect(resolvePreviewDomainForHost('localhost:3000', mappings)).toBeNull()
    expect(resolvePreviewDomainForHost('127.0.0.1:3000', mappings)).toBeNull()
    expect(resolvePreviewDomainForHost('[::1]:3000', mappings)).toBeNull()
    expect(resolvePreviewDomainForHost('dev.localhost', mappings)).toBeNull()

    const explicitLoopback = [{ mainHost: 'localhost', previewDomain: 'local.preview.test' }]
    expect(resolvePreviewDomainForHost('localhost:3000', explicitLoopback)).toBe('local.preview.test')

    expect(buildPreviewFrameSrc([
      { mainHost: 'a', previewDomain: 'p1.example.com' },
      { mainHost: 'b', previewDomain: 'p1.example.com' },
    ])).toEqual(['https://*.p1.example.com:*', 'http://*.p1.example.com:*'])
  })

  test('buildPreviewUrls generates subdomain ticket URLs, direct loopback URLs, and neutralizes open redirects', () => {
    const sub = buildPreviewUrls({
      port: 5173,
      protocol: 'http',
      requestHost: 'board.example.com:8443',
      requestProtocol: 'https',
      mappings,
      ticket: 'tok+1/2',
      nextPath: '//evil.example/steal',
    })
    expect(sub).toEqual({
      port: 5173,
      ticket: 'tok+1/2',
      displayUrl: 'https://5173.p1.example.com:8443/',
      url: 'https://5173.p1.example.com:8443/__agentboard_auth?ticket=tok%2B1%2F2&next=%2F',
      mode: 'subdomain',
    })

    const backslash = buildPreviewUrls({
      port: 5173,
      protocol: 'http',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
      mappings,
      ticket: 'abc',
      nextPath: '/\\evil.example',
    })
    expect(backslash.displayUrl).toBe('https://5173.p1.example.com/')

    const validNext = buildPreviewUrls({
      port: 5173,
      protocol: 'http',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
      mappings,
      ticket: 'abc',
      nextPath: '/app?tab=1#top',
    })
    expect(validNext.displayUrl).toBe('https://5173.p1.example.com/app?tab=1#top')

    const direct = buildPreviewUrls({
      port: 5173,
      protocol: 'https',
      requestHost: '127.0.0.1:9999',
      requestProtocol: 'http',
      mappings,
      ticket: 'ignored',
      nextPath: 'https://evil.example',
    })
    expect(direct).toEqual({
      port: 5173,
      ticket: '',
      url: 'https://localhost:5173/',
      displayUrl: 'https://localhost:5173/',
      mode: 'direct',
    })
  })
})

describe('AC3: /proc/net/tcp parsing and port scanner filtering', () => {
  test('parseProcNetTcp decodes IPv4 and IPv6 LISTEN sockets and skips non-LISTEN or zero-inode entries', () => {
    const tcp4 = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0000000000000000 100 0 0 10 0',
      '   1: 00000000:1435 00000000:0000 01 00000000:00000000 00:00000000 00000000  1000        0 22222 1 0000000000000000 100 0 0 10 0',
      '   2: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 0 1 0000000000000000 100 0 0 10 0',
    ].join('\n')

    expect(parseProcNetTcp(tcp4, false)).toEqual([
      { port: 3000, bindAddress: '127.0.0.1', inode: '11111' },
    ])

    const tcp6 = [
      '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 00000000000000000000000000000000:1435 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 33333 1',
      '   1: 00000000000000000000000001000000:0FA0 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 44444 1',
      '   2: 0000000000000000FFFF00000100007F:2328 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55555 1',
      '   3: B80D0120000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 66666 1',
    ].join('\n')

    expect(parseProcNetTcp(tcp6, true)).toEqual([
      { port: 5173, bindAddress: '::', inode: '33333' },
      { port: 4000, bindAddress: '::1', inode: '44444' },
      { port: 9000, bindAddress: '127.0.0.1', inode: '55555' },
      { port: 8080, bindAddress: '2001:db8:0:0:0:0:0:0', inode: '66666' },
    ])

    expect(parseLsofListening('p42\ncvite\nn*:5173 (LISTEN)\nn[::1]:3000\n')).toEqual([
      { port: 5173, bindAddress: '0.0.0.0', pid: 42, processName: 'vite' },
      { port: 3000, bindAddress: '::1', pid: 42, processName: 'vite' },
    ])
  })

  test('scanLinuxListeningPorts attributes tmux session children and filters selfPort/daemons unless tmux-owned', async () => {
    const procRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-proc-'))
    try {
      await fs.mkdir(path.join(procRoot, 'net'), { recursive: true })
      const makePid = async (pid: number, ppid: number, comm: string, inodes: string[]) => {
        const dir = path.join(procRoot, String(pid))
        await fs.mkdir(path.join(dir, 'fd'), { recursive: true })
        await fs.writeFile(path.join(dir, 'stat'), `${pid} (${comm}) S ${ppid} 1 1 0`)
        await fs.writeFile(path.join(dir, 'comm'), `${comm}\n`)
        for (let i = 0; i < inodes.length; i += 1) {
          await fs.symlink(`socket:[${inodes[i]}]`, path.join(dir, 'fd', String(i + 3)))
        }
      }

      // Sockets:
      // 4040 (selfPort) -> inode 100
      // 5173 (vite child of tmux pane 200) -> inode 101
      // 2222 (sshd standalone, ignored daemon) -> inode 102
      // 8080 (dockerd child of tmux pane 200 -> kept because tmux-owned) -> inode 103
      // 80   (nginx standalone <1024 -> filtered) -> inode 104
      // 7777 (selfPid -> filtered) -> inode 105
      await fs.writeFile(
        path.join(procRoot, 'net', 'tcp'),
        [
          'sl local_address rem_address st tx rx tr tm retrnsmt uid timeout inode',
          ' 0: 00000000:0FC8 00000000:0000 0A 0:0 0:0 0 1000 0 100 1',
          ' 1: 0100007F:1435 00000000:0000 0A 0:0 0:0 0 1000 0 101 1',
          ' 2: 00000000:08AE 00000000:0000 0A 0:0 0:0 0 1000 0 102 1',
          ' 3: 00000000:1F90 00000000:0000 0A 0:0 0:0 0 1000 0 103 1',
          ' 4: 00000000:0050 00000000:0000 0A 0:0 0:0 0 0    0 104 1',
          ' 5: 0100007F:1E61 00000000:0000 0A 0:0 0:0 0 1000 0 105 1',
        ].join('\n')
      )

      await makePid(200, 1, 'bash', [])
      await makePid(201, 200, 'node', ['101'])
      await makePid(300, 1, 'sshd', ['102'])
      await makePid(202, 200, 'dockerd', ['103'])
      await makePid(400, 1, 'nginx', ['104'])
      await makePid(500, 1, 'bun', ['100', '105'])

      const paneOwners = new Map<number, TmuxPaneOwner>([
        [200, { panePid: 200, sessionId: 'sess-1', sessionName: 'frontend' }],
      ])

      const detected = await scanLinuxListeningPorts({
        procRoot,
        selfPort: 4040,
        selfPid: 500,
        paneOwners,
      })

      expect(detected).toEqual([
        {
          port: 5173,
          bindAddress: '127.0.0.1',
          pid: 201,
          processName: 'node',
          sessionId: 'sess-1',
          sessionName: 'frontend',
        },
        {
          port: 8080,
          bindAddress: '0.0.0.0',
          pid: 202,
          processName: 'dockerd',
          sessionId: 'sess-1',
          sessionName: 'frontend',
        },
      ])

      expect(shouldFilterDetectedPort(80, 4040, 400, 500, 'nginx', true)).toBe(false)
      expect(shouldFilterDetectedPort(4040, 4040, 201, 500, 'node', true)).toBe(true)

      const merged = mergePortEntries(
        [{ port: 9000, label: 'API', protocol: 'https', rewriteHost: false }],
        detected,
        4040
      )
      expect(merged.map((m) => m.port)).toEqual([9000, 5173, 8080])
      expect(merged[0]).toMatchObject({ port: 9000, forwarded: true, listening: false, protocol: 'https', rewriteHost: false })
      expect(merged[1]).toMatchObject({ port: 5173, forwarded: false, listening: true, sessionId: 'sess-1' })
    } finally {
      await fs.rm(procRoot, { recursive: true, force: true })
    }
  })
})

describe('AC4: PortForwardStore validation and app_settings persistence', () => {
  test('validatePortRuleInput enforces port range, rejects selfPort, and normalizes defaults', () => {
    expect(validatePortRuleInput(null, 4040).ok).toBe(false)
    expect(validatePortRuleInput({ port: 0 }, 4040).ok).toBe(false)
    expect(validatePortRuleInput({ port: 65536 }, 4040).ok).toBe(false)
    expect(validatePortRuleInput({ port: 3000.5 }, 4040).ok).toBe(false)
    expect(validatePortRuleInput({ port: 4040 }, 4040)).toEqual({
      ok: false,
      error: 'Cannot forward Agentboard server port',
    })
    expect(validatePortRuleInput({ port: 3000, label: 'x'.repeat(41) }, 4040).ok).toBe(false)
    expect(validatePortRuleInput({ port: 3000, protocol: 'ftp' }, 4040).ok).toBe(false)

    expect(validatePortRuleInput({ port: '3000', label: '  Web  ' }, 4040)).toEqual({
      ok: true,
      value: { port: 3000, label: 'Web', protocol: 'http', rewriteHost: true },
    })
  })

  test('createPortForwardStore persists rules in app_settings and supports upsert, get, list, remove, and limit', () => {
    const settings = fakeSettings()
    settings.setAppSetting(
      PORT_FORWARD_RULES_KEY,
      JSON.stringify([
        { port: 4040, label: 'self-ignored', protocol: 'http', rewriteHost: true },
        { port: 'bad' },
        { port: 5173, label: 'Vite', protocol: 'http', rewriteHost: true },
      ])
    )
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })

    expect(store.list()).toEqual([
      { port: 5173, label: 'Vite', protocol: 'http', rewriteHost: true },
    ])

    store.upsert({ port: 3000, label: 'API', protocol: 'https', rewriteHost: false })
    store.upsert({ port: 5173, label: 'Vite6', protocol: 'http', rewriteHost: true })
    expect(store.list().map((r) => r.port)).toEqual([3000, 5173])
    expect(store.get(3000)?.label).toBe('API')
    expect(JSON.parse(settings.map.get(PORT_FORWARD_RULES_KEY) ?? '[]')).toHaveLength(2)

    expect(store.remove(9999)).toBe(false)
    expect(store.remove(3000)).toBe(true)
    expect(store.list().map((r) => r.port)).toEqual([5173])

    for (let i = 0; i < 63; i += 1) {
      store.upsert({ port: 10000 + i, label: '', protocol: 'http', rewriteHost: true })
    }
    expect(() =>
      store.upsert({ port: 20000, label: '', protocol: 'http', rewriteHost: true })
    ).toThrow('limit_reached')
  })
})

describe('AC5: preview proxy auth, cookie isolation, header rewriting, and HTTP/WS bridging', () => {
  const mappings: PortProxyDomainMapping[] = [
    { mainHost: 'board.example.com', previewDomain: 'p.example.com' },
  ]

  function makeDummyServer() {
    let upgradedData: PortProxySocketData | null = null
    const server: ProxyServerLike = {
      upgrade(_req, opts) {
        upgradedData = opts?.data ?? null
        return true
      },
      timeout() {},
    }
    return { server, getUpgradedData: () => upgradedData }
  }

  test('enforces single-use, TTL, port binding, Host-Only preview cookie, and rejects main session cookie', async () => {
    let clock = 1_000_000
    let tokenSeq = 0
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    store.upsert({ port: 3000, label: 'Web', protocol: 'http', rewriteHost: true })
    store.upsert({ port: 3001, label: 'Other', protocol: 'http', rewriteHost: true })

    const proxy = createPortForwardProxy({
      authRequired: true,
      isMainSessionValid: (id) => id === 'main-1',
      store,
      getEntries: () => [],
      selfPort: 4040,
      mappings,
      now: () => clock,
      randomToken: () => `tok-${++tokenSeq}`,
      fetchImpl: mockFetch(async () => new Response('ok')),
    })

    const server: ProxyServerLike = { upgrade: () => false, timeout: () => {} }

    // Ticket bound to port 3000
    const issued = proxy.issueTicket({
      port: 3000,
      authSessionId: 'main-1',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
      nextPath: '/dashboard',
    })
    expect(issued.mode).toBe('subdomain')
    expect(issued.ticket).toBe('tok-1')

    // Wrong port cannot redeem ticket for 3000
    const wrongPortRes = await proxy.handleRequest(
      new Request(`https://3001.p.example.com${PREVIEW_AUTH_PATH}?ticket=tok-1&next=/`),
      server,
      '1.2.3.4'
    )
    expect(wrongPortRes?.status).toBe(401)

    // Consumed ticket cannot be reused even on the right port
    const replayAfterWrongPort = await proxy.handleRequest(
      new Request(`https://3000.p.example.com${PREVIEW_AUTH_PATH}?ticket=tok-1&next=/`),
      server,
      '1.2.3.4'
    )
    expect(replayAfterWrongPort?.status).toBe(401)

    // Expired ticket fails
    proxy.issueTicket({
      port: 3000,
      authSessionId: 'main-1',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
    })
    clock += 61_000
    const expiredRes = await proxy.handleRequest(
      new Request(`https://3000.p.example.com${PREVIEW_AUTH_PATH}?ticket=tok-2&next=/`),
      server,
      '1.2.3.4'
    )
    expect(expiredRes?.status).toBe(401)

    // Fresh ticket redeems once, sets Host-Only preview cookie (no Domain=), redirects cleanly
    const fresh = proxy.issueTicket({
      port: 3000,
      authSessionId: 'main-1',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
      nextPath: '/app',
    })
    const authRes = await proxy.handleRequest(
      new Request(fresh.url, { headers: { 'x-forwarded-proto': 'https' } }),
      server,
      '1.2.3.4'
    )
    expect(authRes?.status).toBe(302)
    expect(authRes?.headers.get('location')).toBe('/app')
    const setCookie = authRes?.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain(`${PREVIEW_COOKIE_NAME}=tok-4`)
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=None')
    expect(setCookie).toContain('Secure')
    expect(setCookie).not.toContain('Domain=')

    // Main session cookie alone is rejected on preview subdomain
    const mainOnlyRes = await proxy.handleRequest(
      new Request('https://3000.p.example.com/', {
        headers: { cookie: 'agentboard_session=main-1' },
      }),
      server,
      '1.2.3.4'
    )
    expect(mainOnlyRes?.status).toBe(401)

    const validRes = await proxy.handleRequest(
      new Request('https://3000.p.example.com/hello', {
        headers: { cookie: `${PREVIEW_COOKIE_NAME}=tok-4` },
      }),
      server,
      '1.2.3.4'
    )
    expect(validRes?.status).toBe(200)

    // Preview cookie works only for port 3000, not port 3001
    const otherPortWithCookie = await proxy.handleRequest(
      new Request('https://3001.p.example.com/', {
        headers: { cookie: `${PREVIEW_COOKIE_NAME}=tok-4` },
      }),
      server,
      '1.2.3.4'
    )
    expect(otherPortWithCookie?.status).toBe(401)
  })

  test('strips Agentboard cookies, rewrites Host/Origin/Location/CSP/X-Frame-Options, and bridges HTTP + WebSocket', async () => {
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    store.upsert({ port: 5173, label: 'Vite', protocol: 'http', rewriteHost: true })

    let capturedFetchUrl = ''
    let capturedFetchHeaders: Record<string, string> = {}

    class MockUpstreamWebSocket extends EventTarget {
      static CONNECTING = 0
      static OPEN = 1
      static CLOSED = 3
      readyState = MockUpstreamWebSocket.CONNECTING
      binaryType = 'blob'
      sent: Array<string | Buffer> = []
      closedWith: { code?: number; reason?: string } | null = null

      send(data: string | Buffer) {
        this.sent.push(data)
      }
      close(code?: number, reason?: string) {
        this.readyState = MockUpstreamWebSocket.CLOSED
        this.closedWith = { code, reason }
      }
    }

    let createdWsUrl = ''
    let createdWsOpts: { protocols?: string[]; headers?: Record<string, string> } = {}
    let upstreamWs: MockUpstreamWebSocket | null = null

    const proxy = createPortForwardProxy({
      authRequired: true,
      isMainSessionValid: () => true,
      store,
      getEntries: () => [],
      selfPort: 4040,
      mappings,
      randomToken: () => 'preview-tok',
      fetchImpl: mockFetch(async (input, init) => {
        capturedFetchUrl = String(input)
        capturedFetchHeaders = (init?.headers ?? {}) as Record<string, string>
        return new Response('redirecting', {
          status: 302,
          headers: {
            Location: 'http://127.0.0.1:5173/login?next=1',
            'Content-Encoding': 'gzip',
            'Content-Length': '99',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; script-src 'self'",
          },
        })
      }),
      createUpstreamWebSocket: (url, options) => {
        createdWsUrl = url
        createdWsOpts = options
        upstreamWs = new MockUpstreamWebSocket()
        return upstreamWs as unknown as WebSocket
      },
    })

    const { server, getUpgradedData } = makeDummyServer()
    const ticket = proxy.issueTicket({
      port: 5173,
      authSessionId: 'main-1',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
    })
    await proxy.handleRequest(new Request(ticket.url), server, '1.2.3.4')

    const httpRes = await proxy.handleRequest(
      new Request('https://5173.p.example.com/api/ping?a=1', {
        headers: {
          host: '5173.p.example.com',
          origin: 'https://5173.p.example.com',
          'x-forwarded-proto': 'https',
          cookie: `agentboard_session=secret; ${PREVIEW_COOKIE_NAME}=preview-tok; app_pref=dark`,
        },
      }),
      server,
      '9.8.7.6'
    )

    expect(capturedFetchUrl).toBe('http://127.0.0.1:5173/api/ping?a=1')
    expect(capturedFetchHeaders.host).toBe('localhost:5173')
    expect(capturedFetchHeaders.origin).toBe('http://localhost:5173')
    expect(capturedFetchHeaders.cookie).toBe('app_pref=dark')
    expect(capturedFetchHeaders['x-forwarded-host']).toBe('5173.p.example.com')
    expect(capturedFetchHeaders['x-forwarded-for']).toBe('9.8.7.6')

    expect(httpRes?.status).toBe(302)
    expect(httpRes?.headers.get('location')).toBe('https://5173.p.example.com/login?next=1')
    expect(httpRes?.headers.get('x-frame-options')).toBeNull()
    expect(httpRes?.headers.get('content-encoding')).toBeNull()
    expect(httpRes?.headers.get('content-length')).toBeNull()
    expect(httpRes?.headers.get('content-security-policy')).toBe("default-src 'self'; script-src 'self'")

    // Helper sanity checks
    expect(stripInternalCookies('agentboard_session=a; agentboard_preview_session=b')).toBeNull()
    expect(rewriteUpstreamLocation('http://localhost:5173/ok', 5173, 'https://5173.p.example.com')).toBe(
      'https://5173.p.example.com/ok'
    )
    expect(relaxFrameAncestorsCsp("frame-ancestors 'self'")).toBe('')

    // WebSocket upgrade + bidirectional relay
    const wsRes = await proxy.handleRequest(
      new Request('https://5173.p.example.com/hmr?token=1', {
        headers: {
          upgrade: 'websocket',
          'sec-websocket-protocol': 'vite-hmr, json',
          cookie: `${PREVIEW_COOKIE_NAME}=preview-tok; app_pref=dark`,
        },
      }),
      server,
      '9.8.7.6'
    )
    expect(wsRes).toBeUndefined()

    const wsData = getUpgradedData()
    expect(isPortProxySocketData(wsData)).toBe(true)

    const sentToClient: Array<string | Uint8Array> = []
    const clientClosedEvents: Array<{ code?: number; reason?: string }> = []
    const fakeClientWs = {
      data: wsData!,
      send(msg: string | Uint8Array) {
        sentToClient.push(msg)
      },
      close(code?: number, reason?: string) {
        clientClosedEvents.push({ code, reason })
      },
    } as unknown as ServerWebSocket<PortProxySocketData>

    proxy.websocket.open(fakeClientWs)
    expect(createdWsUrl).toBe('ws://127.0.0.1:5173/hmr?token=1')
    expect(createdWsOpts.protocols).toEqual(['vite-hmr', 'json'])
    expect(createdWsOpts.headers?.cookie).toBe('app_pref=dark')

    // Buffered before upstream open, flushed once open fires
    proxy.websocket.message(fakeClientWs, 'early-hello')
    expect(upstreamWs!.sent).toEqual([])
    upstreamWs!.readyState = MockUpstreamWebSocket.OPEN
    upstreamWs!.dispatchEvent(new Event('open'))
    expect(upstreamWs!.sent).toEqual(['early-hello'])

    proxy.websocket.message(fakeClientWs, new Uint8Array([1, 2]))
    expect(upstreamWs!.sent).toHaveLength(2)

    upstreamWs!.dispatchEvent(new MessageEvent('message', { data: 'hmr-update' }))
    upstreamWs!.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([7, 8]).buffer }))
    expect(sentToClient[0]).toBe('hmr-update')
    expect(Array.from(sentToClient[1] as Uint8Array)).toEqual([7, 8])

    upstreamWs!.dispatchEvent(new CloseEvent('close', { code: 1000, reason: 'done' }))
    expect(clientClosedEvents).toEqual([{ code: 1000, reason: 'done' }])
  })
})

describe('AC6: preview subdomain isolation from Agentboard /api/* and /ws routes', () => {
  const mappings: PortProxyDomainMapping[] = [
    { mainHost: 'board.example.com', previewDomain: 'p.example.com' },
  ]

  test('preview subdomain requests to /api/* and /ws hit preview proxy and never reach Agentboard routes', async () => {
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    store.upsert({ port: 3000, label: 'App', protocol: 'http', rewriteHost: true })

    let agentboardRouteHits = 0
    let upstreamFetchUrl = ''
    let wsUpgradedPort = 0

    const app = new Hono()
    app.all('*', (c) => {
      agentboardRouteHits += 1
      return c.json({ agentboard: true })
    })

    const entries: PortEntry[] = []
    const proxy = createPortForwardProxy({
      authRequired: true,
      isMainSessionValid: () => true,
      store,
      getEntries: () => entries,
      selfPort: 4040,
      mappings,
      randomToken: () => 'isolated-tok',
      fetchImpl: mockFetch(async (url) => {
        upstreamFetchUrl = String(url)
        return new Response(JSON.stringify({ upstream: true }), { status: 200 })
      }),
    })

    const fakeServer: ProxyServerLike = {
      upgrade(_req, opts) {
        wsUpgradedPort = opts?.data?.port ?? 0
        return true
      },
      timeout() {},
    }

    const dispatch = async (req: Request) => {
      if (proxy.matchRequestHost(req)) {
        return proxy.handleRequest(req, fakeServer, '127.0.0.1')
      }
      if (new URL(req.url).pathname === '/ws') {
        agentboardRouteHits += 1
        return new Response('agentboard-ws', { status: 200 })
      }
      return app.fetch(req)
    }

    // Unauthenticated preview request to /api/ports -> blocked at proxy (401), 0 Agentboard hits
    const unauthApi = await dispatch(new Request('https://3000.p.example.com/api/ports'))
    expect(unauthApi?.status).toBe(401)
    expect(agentboardRouteHits).toBe(0)

    // Establish preview session
    const ticket = proxy.issueTicket({
      port: 3000,
      authSessionId: 'main-1',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
    })
    await dispatch(new Request(ticket.url))

    // Authenticated preview request to /api/sessions -> forwarded to upstream port 3000, 0 Agentboard hits
    const proxiedApi = await dispatch(
      new Request('https://3000.p.example.com/api/sessions', {
        headers: { cookie: `${PREVIEW_COOKIE_NAME}=isolated-tok` },
      })
    )
    expect(proxiedApi?.status).toBe(200)
    expect(upstreamFetchUrl).toBe('http://127.0.0.1:3000/api/sessions')
    expect(agentboardRouteHits).toBe(0)

    // Authenticated preview /ws upgrade -> upgrades via port-proxy for 3000, 0 Agentboard hits
    const proxiedWs = await dispatch(
      new Request('https://3000.p.example.com/ws', {
        headers: {
          upgrade: 'websocket',
          cookie: `${PREVIEW_COOKIE_NAME}=isolated-tok`,
        },
      })
    )
    expect(proxiedWs).toBeUndefined()
    expect(wsUpgradedPort).toBe(3000)
    expect(agentboardRouteHits).toBe(0)
  })

  test('main host requests bypass preview proxy and execute /api/ports CRUD + ticket routes', async () => {
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    const proxy = createPortForwardProxy({
      authRequired: true,
      isMainSessionValid: () => true,
      store,
      getEntries: () => [],
      selfPort: 4040,
      mappings,
      randomToken: () => 'route-tok',
    })

    const scanner = {
      entries: () => mergePortEntries(store.list(), [], 4040),
      refreshRules: () => mergePortEntries(store.list(), [], 4040),
      recordTerminalOutput: () => {},
      dismissAutoForward: () => false,
      scanNow: async () => mergePortEntries(store.list(), [], 4040),
      setAudience: () => {},
      stop: () => {},
    }

    const app = new Hono()
    registerPortForwardRoutes(app, {
      store,
      scanner,
      proxy,
      config: { domainMappings: mappings, selfPort: 4040 },
      authenticate: () => ({ authenticated: true, sessionId: 'main-1', reason: null }),
      tlsEnabled: true,
    })

    const mainReq = new Request('https://board.example.com/api/ports', {
      method: 'POST',
      headers: { host: 'board.example.com', 'content-type': 'application/json' },
      body: JSON.stringify({ port: 5173, label: 'Vite' }),
    })
    expect(proxy.matchRequestHost(mainReq)).toBeNull()

    const createRes = await app.fetch(mainReq)
    expect(createRes.status).toBe(201)

    const ticketRes = await app.fetch(
      new Request('https://board.example.com/api/ports/5173/ticket', {
        method: 'POST',
        headers: { host: 'board.example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ nextPath: '/home' }),
      })
    )
    expect(ticketRes.status).toBe(200)
    const ticketBody = (await ticketRes.json()) as { mode: string; displayUrl: string }
    expect(ticketBody.mode).toBe('subdomain')
    expect(ticketBody.displayUrl).toBe('https://5173.p.example.com/home')

    const delRes = await app.fetch(
      new Request('https://board.example.com/api/ports/5173', { method: 'DELETE' })
    )
    expect(delRes.status).toBe(200)
    const delMissing = await app.fetch(
      new Request('https://board.example.com/api/ports/5173', { method: 'DELETE' })
    )
    expect(delMissing.status).toBe(404)
  })
})

describe('scanner helper sanity', () => {
  test('mergePortEntries sorts forwarded first, then tmux-owned listening, then other listening', () => {
    const sessions: Session[] = []
    expect(sessions).toHaveLength(0)
    const entries = mergePortEntries(
      [{ port: 9000, label: 'Admin', protocol: 'http', rewriteHost: true }],
      [
        { port: 8080, bindAddress: '0.0.0.0' },
        { port: 5173, bindAddress: '127.0.0.1', sessionId: 's1', sessionName: 'dev' },
      ],
      4040
    )
    expect(entries.map((e) => e.port)).toEqual([9000, 5173, 8080])
  })
  test('extractLocalUrlsFromTerminalOutput strips ANSI and captures subpaths without gluing cursor-moved TUI text', () => {
    const chunk =
      '\x1b[32m  ➜  Local:\x1b[39m   \x1b[36mhttp://localhost:3000/water-sim/showcase\x1b[39m.\n' +
      'Also ready at https://127.0.0.1:8443/api?v=1\n' +
      'http://localhost:8765/\x1b[12;40H-Agentboard中文说明'
    expect(extractLocalUrlsFromTerminalOutput(chunk)).toEqual([
      { port: 3000, protocol: 'http', nextPath: '/water-sim/showcase' },
      { port: 8443, protocol: 'https', nextPath: '/api?v=1' },
      { port: 8765, protocol: 'http', nextPath: '/' },
    ])
    expect(extractLocalUrlsFromTerminalOutput('plain output without urls')).toEqual([])
  })

  test('createPortScannerHub auto-forwards newly started ports and enriches terminal URL hints', async () => {
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    let mockDetected = [{ port: 8000, bindAddress: '127.0.0.1', processName: 'bg-daemon' }]
    let latest: PortEntry[] = []

    const hub = createPortScannerHub({
      store,
      selfPort: 4040,
      intervalMs: 0,
      getSessions: () => [],
      onChange: (entries) => {
        latest = entries
      },
      scanFn: async () => mockDetected,
    })

    // First scan captures baseline (8000 is pre-existing, not auto-forwarded).
    await hub.scanNow()
    const base8000 = latest.find((e) => e.port === 8000)
    expect(base8000?.listening).toBe(true)
    expect(base8000?.forwarded).toBe(false)

    // Detached/Docker port 3000 starts later + terminal prints subpath URL.
    hub.recordTerminalOutput('sess-water', 'water-sim', 'Ready at http://localhost:3000/water-sim/showcase')
    mockDetected = [
      ...mockDetected,
      { port: 3000, bindAddress: '0.0.0.0', processName: 'node' },
    ]
    await hub.scanNow()
    const auto3000 = latest.find((e) => e.port === 3000)
    expect(auto3000?.forwarded).toBe(true)
    expect(auto3000?.autoForwarded).toBe(true)
    expect(auto3000?.sessionId).toBe('sess-water')
    expect(auto3000?.sessionName).toBe('water-sim')
    expect(auto3000?.detectedPath).toBe('/water-sim/showcase')

    // Dismissing auto-forwarded port keeps it out of forwarded while running.
    expect(hub.dismissAutoForward(3000)).toBe(true)
    await hub.scanNow()
    expect(latest.find((e) => e.port === 3000)?.forwarded).toBe(false)

    // Stopping and restarting 3000 re-enables auto-forward cleanly.
    mockDetected = [{ port: 8000, bindAddress: '127.0.0.1', processName: 'bg-daemon' }]
    await hub.scanNow()
    mockDetected = [
      { port: 8000, bindAddress: '127.0.0.1', processName: 'bg-daemon' },
      { port: 3000, bindAddress: '127.0.0.1', processName: 'node' },
    ]
    await hub.scanNow()
    expect(latest.find((e) => e.port === 3000)?.autoForwarded).toBe(true)
    hub.stop()
  })

  test('public port visibility allows anonymous access only for that port while keeping others private', async () => {
    const mappings: PortProxyDomainMapping[] = [
      { mainHost: 'board.example.com', previewDomain: 'p.example.com' },
    ]
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    store.upsert({
      port: 3000,
      label: 'Showcase',
      protocol: 'http',
      rewriteHost: true,
      visibility: 'public',
      path: '/water-sim/showcase',
    })
    store.upsert({
      port: 3001,
      label: 'Private App',
      protocol: 'http',
      rewriteHost: true,
    })

    const proxy = createPortForwardProxy({
      authRequired: true,
      isMainSessionValid: () => true,
      store,
      getEntries: () => [],
      selfPort: 4040,
      mappings,
      fetchImpl: mockFetch(async () => new Response('<h1>Public OK</h1>', { status: 200 })),
    })
    const server: ProxyServerLike = { upgrade: () => false, timeout: () => {} }

    // Public port 3000 serves anonymously without any cookie or ticket
    const pubRes = await proxy.handleRequest(
      new Request('https://3000.p.example.com/water-sim/showcase', {
        headers: { host: '3000.p.example.com' },
      }),
      server,
      '1.1.1.1'
    )
    expect(pubRes?.status).toBe(200)
    expect(await pubRes?.text()).toBe('<h1>Public OK</h1>')

    // Ticket API for public port returns clean direct URL (no ticket needed)
    const ticket = proxy.issueTicket({
      port: 3000,
      authSessionId: 'main-1',
      requestHost: 'board.example.com',
      requestProtocol: 'https',
      nextPath: '/water-sim/showcase',
    })
    expect(ticket.ticket).toBe('')
    expect(ticket.url).toBe('https://3000.p.example.com/water-sim/showcase')

    // Private port 3001 still requires authentication
    const privRes = await proxy.handleRequest(
      new Request('https://3001.p.example.com/', {
        headers: { host: '3001.p.example.com' },
      }),
      server,
      '1.1.1.1'
    )
    expect(privRes?.status).toBe(401)
  })

  test('open preview mode (default authRequired: false) serves ports without tickets, refreshes entries on demand, and still isolates selfPort', async () => {
    const mappings: PortProxyDomainMapping[] = [
      { mainHost: 'board.example.com', previewDomain: 'p.example.com' },
    ]
    const settings = fakeSettings()
    const store = createPortForwardStore({ ...settings, selfPort: 4040 })
    let entries: PortEntry[] = []
    let refreshCount = 0
    let clock = 5_000_000
    let lastFetchedUrl = ''
    let lastForwardedCookie: string | undefined

    const proxy = createPortForwardProxy({
      authRequired: false,
      isMainSessionValid: () => false,
      store,
      getEntries: () => entries,
      refreshEntries: async () => {
        refreshCount += 1
        entries = [
          {
            port: 8765,
            label: '',
            protocol: 'http',
            rewriteHost: true,
            forwarded: false,
            listening: true,
            bindAddress: '192.168.100.123',
          },
        ]
        return entries
      },
      selfPort: 4040,
      mappings,
      now: () => clock,
      fetchImpl: mockFetch(async (input, init) => {
        lastFetchedUrl = String(input)
        lastForwardedCookie = ((init?.headers ?? {}) as Record<string, string>).cookie
        return new Response('<h1>Direct OK</h1>', { status: 200 })
      }),
    })
    const server: ProxyServerLike = { upgrade: () => false, timeout: () => {} }

    // Newly listening port discovered on demand even when no UI polling is running
    const directRes = await proxy.handleRequest(
      new Request('https://8765.p.example.com/run', {
        headers: {
          host: '8765.p.example.com',
          cookie: 'agentboard_session=secret; logto_session=abc',
        },
      }),
      server,
      '1.2.3.4'
    )
    expect(directRes?.status).toBe(200)
    expect(await directRes?.text()).toBe('<h1>Direct OK</h1>')
    expect(refreshCount).toBe(1)
    expect(lastFetchedUrl).toBe('http://192.168.100.123:8765/run')
    expect(lastForwardedCookie).toBe('logto_session=abc')

    // Unforwarded / non-listening port stays 403 and respects cooldown throttle
    const closedRes = await proxy.handleRequest(
      new Request('https://9999.p.example.com/', { headers: { host: '9999.p.example.com' } }),
      server,
      '1.2.3.4'
    )
    expect(closedRes?.status).toBe(403)
    expect(refreshCount).toBe(1)

    // After cooldown expires, another unknown port triggers a fresh scan
    clock += 1500
    const closedAgain = await proxy.handleRequest(
      new Request('https://9999.p.example.com/', { headers: { host: '9999.p.example.com' } }),
      server,
      '1.2.3.4'
    )
    expect(closedAgain?.status).toBe(403)
    expect(refreshCount).toBe(2)

    // Agentboard selfPort remains blocked even with preview auth disabled
    const selfRes = await proxy.handleRequest(
      new Request('https://4040.p.example.com/', { headers: { host: '4040.p.example.com' } }),
      server,
      '1.2.3.4'
    )
    expect(selfRes?.status).toBe(403)

    // Old /__agentboard_auth links still cleanly redirect without 404/401
    const legacyAuth = await proxy.handleRequest(
      new Request(`https://8765.p.example.com${PREVIEW_AUTH_PATH}?ticket=old&next=%2Fview`),
      server,
      '1.2.3.4'
    )
    expect(legacyAuth?.status).toBe(302)
    expect(legacyAuth?.headers.get('location')).toBe('/view')

    // issueTicket returns clean direct URL without ticket query string
    const ticket = proxy.issueTicket({
      port: 8765,
      authSessionId: null,
      requestHost: 'board.example.com:8443',
      requestProtocol: 'https',
      nextPath: '/view',
    })
    expect(ticket.ticket).toBe('')
    expect(ticket.url).toBe('https://8765.p.example.com:8443/view')
  })
})
