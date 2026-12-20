import { describe, expect, test } from 'bun:test'
import { parseLocalhostPortUrl, type PortForwardConfig } from '@shared/portForward'
import {
  EXPLORER_PANEL_ID,
  MAX_PANES,
  PORTS_PANEL_ID,
  capTerminalPanes,
  filePanelId,
  isPreviewPanelId,
  isSidebarToolPanelId,
  isToolPanelId,
  keepPanes,
  parsePreviewPanelId,
  pickContentGroup,
  previewPanelId,
  terminalPaneCount,
} from '../lib/filePanels'
import { resolvePortDisplayUrl } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'

const terminals = (count: number) => Array.from({ length: count }, (_, i) => `term-${i}`)

describe('AC7: tool panel bookkeeping for PORTS_PANEL_ID and preview:<port>', () => {
  test('treats PORTS_PANEL_ID and preview:<port> as tool panels, excludes them from MAX_PANES, and preserves them on prune', () => {
    expect(PORTS_PANEL_ID).toBe('ports')
    const p3000 = previewPanelId(3000)
    const p5173 = previewPanelId(5173)
    expect(p3000).toBe('preview:3000')
    expect(isPreviewPanelId(p3000)).toBe(true)
    expect(parsePreviewPanelId(p3000)).toBe(3000)
    expect(parsePreviewPanelId('preview:0')).toBeNull()
    expect(parsePreviewPanelId('preview:65536')).toBeNull()
    expect(parsePreviewPanelId('preview:abc')).toBeNull()
    expect(isPreviewPanelId('file:["s1","/a"]')).toBe(false)

    expect(isToolPanelId(PORTS_PANEL_ID)).toBe(true)
    expect(isToolPanelId(p3000)).toBe(true)
    expect(isSidebarToolPanelId(PORTS_PANEL_ID)).toBe(true)
    expect(isSidebarToolPanelId(EXPLORER_PANEL_ID)).toBe(true)
    expect(isSidebarToolPanelId(p3000)).toBe(false)

    const fullTerminals = terminals(MAX_PANES)
    const mixed = [PORTS_PANEL_ID, EXPLORER_PANEL_ID, p3000, p5173, ...fullTerminals]
    expect(terminalPaneCount(mixed)).toBe(MAX_PANES)

    // keepPanes preserves PORTS_PANEL_ID and preview:<port> even when all terminal sessions disappear
    const liveFile = filePanelId('term-0', '/README.md')
    const deadFile = filePanelId('gone', '/README.md')
    expect(
      keepPanes([PORTS_PANEL_ID, p3000, liveFile, deadFile, 'term-0', 'gone'], new Set(['term-0']))
    ).toEqual([PORTS_PANEL_ID, p3000, liveFile, 'term-0'])

    // capTerminalPanes keeps tool panels while capping terminal panes at MAX_PANES
    const overCap = [PORTS_PANEL_ID, p3000, ...terminals(MAX_PANES + 3), p5173]
    const capped = capTerminalPanes(overCap)
    expect(capped).toContain(PORTS_PANEL_ID)
    expect(capped).toContain(p3000)
    expect(capped).toContain(p5173)
    expect(terminalPaneCount(capped)).toBe(MAX_PANES)

    // pickContentGroup avoids sidebar-only groups containing explorer/ports
    expect(
      pickContentGroup(
        [
          { id: 'sidebar', panelIds: [EXPLORER_PANEL_ID, PORTS_PANEL_ID] },
          { id: 'main', panelIds: ['term-0'] },
        ],
        'sidebar'
      )
    ).toBe('main')
    expect(
      pickContentGroup([{ id: 'sidebar', panelIds: [PORTS_PANEL_ID] }], 'sidebar')
    ).toBeNull()
  })
})

describe('AC7: localhost URL parsing and display URL resolution', () => {
  test('parseLocalhostPortUrl parses loopback http(s) URLs, sanitizes paths, and rejects non-loopback/invalid URLs', () => {
    expect(parseLocalhostPortUrl('http://localhost:5173/app?tab=1#top')).toEqual({
      port: 5173,
      protocol: 'http',
      nextPath: '/app?tab=1#top',
    })
    expect(parseLocalhostPortUrl('https://127.0.0.1:8443/login')).toEqual({
      port: 8443,
      protocol: 'https',
      nextPath: '/login',
    })
    expect(parseLocalhostPortUrl('http://[::1]:3000/ws')).toEqual({
      port: 3000,
      protocol: 'http',
      nextPath: '/ws',
    })
    expect(parseLocalhostPortUrl('http://0.0.0.0:4000')).toEqual({
      port: 4000,
      protocol: 'http',
      nextPath: '/',
    })
    expect(parseLocalhostPortUrl('http://localhost')).toEqual({
      port: 80,
      protocol: 'http',
      nextPath: '/',
    })
    expect(parseLocalhostPortUrl('https://localhost')).toEqual({
      port: 443,
      protocol: 'https',
      nextPath: '/',
    })

    expect(parseLocalhostPortUrl('https://example.com:3000')).toBeNull()
    expect(parseLocalhostPortUrl('ws://localhost:3000')).toBeNull()
    expect(parseLocalhostPortUrl('http://localhost:70000')).toBeNull()
    expect(parseLocalhostPortUrl('not-a-url')).toBeNull()
  })

  test('resolvePortDisplayUrl matches subdomain vs direct mode and sanitizes nextPath', () => {
    const config: PortForwardConfig = {
      selfPort: 4040,
      domainMappings: [
        { mainHost: 'board.example.com', previewDomain: 'p1.example.com' },
        { mainHost: '*', previewDomain: 'p-wild.example.com' },
      ],
    }

    expect(
      resolvePortDisplayUrl(
        5173,
        'http',
        config,
        { protocol: 'https:', hostname: 'board.example.com', port: '8443' },
        '/docs?q=1'
      )
    ).toEqual({
      url: 'https://5173.p1.example.com:8443/docs?q=1',
      mode: 'subdomain',
    })

    expect(
      resolvePortDisplayUrl(
        5173,
        'http',
        config,
        { protocol: 'https:', hostname: 'custom.example.com', port: '' },
        '//evil.example'
      )
    ).toEqual({
      url: 'https://5173.p-wild.example.com/',
      mode: 'subdomain',
    })

    expect(
      resolvePortDisplayUrl(
        3000,
        'https',
        config,
        { protocol: 'http:', hostname: '127.0.0.1', port: '4040' },
        '/api'
      )
    ).toEqual({
      url: 'https://localhost:3000/api',
      mode: 'direct',
    })
  })

  test('portForwardStore notifies for newly started detached ports and restarts', () => {
    const store = usePortForwardStore.getState()
    store.reset()

    // Initial snapshot does not fire toast notifications.
    const first = store.setSnapshot([
      { port: 8000, label: '', protocol: 'http', rewriteHost: true, forwarded: false, listening: true },
    ])
    expect(first).toEqual([])

    // Newly started detached auto-forwarded port triggers notification.
    const second = store.setSnapshot([
      { port: 8000, label: '', protocol: 'http', rewriteHost: true, forwarded: false, listening: true },
      {
        port: 3000,
        label: '',
        protocol: 'http',
        rewriteHost: true,
        forwarded: true,
        autoForwarded: true,
        listening: true,
        detectedPath: '/water-sim/showcase',
      },
    ])
    expect(second.map((p) => p.port)).toEqual([3000])

    // Stopping then restarting port 3000 triggers notification again.
    expect(
      store.setSnapshot([
        { port: 8000, label: '', protocol: 'http', rewriteHost: true, forwarded: false, listening: true },
      ])
    ).toEqual([])
    const restarted = store.setSnapshot([
      { port: 8000, label: '', protocol: 'http', rewriteHost: true, forwarded: false, listening: true },
      { port: 3000, label: '', protocol: 'http', rewriteHost: true, forwarded: true, autoForwarded: true, listening: true },
    ])
    expect(restarted.map((p) => p.port)).toEqual([3000])
    store.reset()
  })
})
