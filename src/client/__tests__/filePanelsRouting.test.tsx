import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Session } from '@shared/types'
import { useFileViewer } from '../hooks/useFileViewer'
import FileManagerModal from '../components/FileManagerModal'
import { useWorkspaceStore } from '../stores/workspaceStore'

const globalAny = globalThis as Record<string, unknown>
const originalDocument = globalAny.document
const originalWindow = globalAny.window
const originalFetch = globalAny.fetch

const session = {
  id: 's1',
  name: 'session',
  tmuxWindow: 'agentboard:s1',
  projectPath: '/work/project',
  status: 'waiting',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
} as unknown as Session

type Viewer = { openPreview: (path: string, line?: number, column?: number) => void; viewer: unknown }

function renderHook() {
  const result: { current: Viewer | null } = { current: null }
  function Harness() {
    result.current = useFileViewer(session, 'u')
    return null
  }
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(createElement(Harness))
  })
  return { renderer, result }
}

const mounted: TestRenderer.ReactTestRenderer[] = []

beforeEach(() => {
  globalAny.window = { addEventListener() {}, removeEventListener() {} }
  globalAny.document = undefined
  useWorkspaceStore.setState({ fileRequest: null, fileTabsAvailable: false })
})

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    try { act(() => { renderer.unmount() }) } catch { /* already unmounted */ }
  }
  globalAny.document = originalDocument
  globalAny.fetch = originalFetch
  useWorkspaceStore.setState({ fileRequest: null, fileTabsAvailable: false })
})

afterAll(() => {
  globalAny.document = originalDocument
  globalAny.window = originalWindow
})

describe('useFileViewer routing', () => {
  test('F1/F2: with workspace tabs available, a file opens as a tab and shows no modal', async () => {
    useWorkspaceStore.setState({ fileTabsAvailable: true })
    globalAny.fetch = (async (url: string) => {
      expect(String(url)).toContain('/api/files/resolve?')
      return new Response(JSON.stringify({ path: '/work/project/a.md', name: 'a.md', type: 'file' }))
    }) as unknown as typeof fetch
    const { renderer, result } = renderHook()
    mounted.push(renderer)
    await act(async () => {
      result.current!.openPreview('a.md', 12, 3)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(result.current!.viewer).toBeNull()
    expect(useWorkspaceStore.getState().fileRequest).toMatchObject({
      sessionId: 's1', systemUser: 'u', path: '/work/project/a.md', line: 12, column: 3,
    })
  })

  test('a folder opens in the file manager instead of a tab', async () => {
    useWorkspaceStore.setState({ fileTabsAvailable: true })
    globalAny.fetch = (async () =>
      new Response(JSON.stringify({ path: '/work/project/runs/_scratch', name: '_scratch', type: 'directory' }))
    ) as unknown as typeof fetch
    const { renderer, result } = renderHook()
    mounted.push(renderer)
    await act(async () => {
      result.current!.openPreview('/work/project/runs/_scratch/')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(useWorkspaceStore.getState().fileRequest).toBeNull()
    expect(result.current!.viewer).not.toBeNull()
  })

  test('F2: without workspace tabs the preview falls back to the floating modal', () => {
    const { renderer, result } = renderHook()
    mounted.push(renderer)
    act(() => { result.current!.openPreview('/work/project/a.md', 12, 3) })

    expect(result.current!.viewer).not.toBeNull()
    expect(useWorkspaceStore.getState().fileRequest).toBeNull()
  })
})

describe('file manager preview', () => {
  test('F5: the manager keeps its own floating preview and never opens a tab', () => {
    useWorkspaceStore.setState({ fileTabsAvailable: true })
    const html = renderToStaticMarkup(createElement(FileManagerModal, {
      session,
      systemUser: 'u',
      initialPreview: { path: '/work/project/a.md' },
      onClose: () => {},
    }))
    expect(html).toContain('data-testid="file-preview-modal"')
    expect(useWorkspaceStore.getState().fileRequest).toBeNull()
  })
})
