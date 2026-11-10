import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ReactNode } from 'react'
import type { Session } from '@shared/types'
import { useFileViewer } from '../hooks/useFileViewer'

const globalAny = globalThis as Record<string, unknown>
const originalDocument = globalAny.document
const originalWindow = globalAny.window

const REACT_PORTAL = Symbol.for('react.portal')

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

type Viewer = { openPreview: (path: string) => void; viewer: ReactNode }

/** Renders the hook and exposes its latest return value. */
function renderHook() {
  const result: { current: Viewer | null } = { current: null }
  function Harness() {
    result.current = useFileViewer(session, 'u')
    return null
  }
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<Harness />)
  })
  return { renderer, result }
}

const mounted: TestRenderer.ReactTestRenderer[] = []

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    try {
      act(() => {
        renderer.unmount()
      })
    } catch {
      // Already unmounted.
    }
  }
  globalAny.document = originalDocument
})

// The hook's Escape-key effect needs a window while a preview is open.
beforeEach(() => {
  globalAny.window = { addEventListener() {}, removeEventListener() {} }
})

afterAll(() => {
  globalAny.document = originalDocument
  globalAny.window = originalWindow
})

function isPortal(node: unknown): node is { $$typeof: symbol; containerInfo: unknown } {
  return typeof node === 'object' && node !== null && (node as { $$typeof?: unknown }).$$typeof === REACT_PORTAL
}

describe('useFileViewer viewer rendering', () => {
  test('the viewer is null while nothing is open', () => {
    globalAny.document = undefined
    const { renderer, result } = renderHook()
    mounted.push(renderer)
    expect(result.current!.viewer).toBeNull()
  })

  test('without a document the opened viewer is a plain element, not a portal', () => {
    globalAny.document = undefined
    const { renderer, result } = renderHook()
    mounted.push(renderer)
    act(() => {
      result.current!.openPreview('/work/project/notes.txt')
    })
    const viewer = result.current!.viewer
    expect(viewer).not.toBeNull()
    expect(isPortal(viewer)).toBe(false)
    expect(typeof viewer).toBe('object')
    expect((viewer as { $$typeof?: unknown }).$$typeof).toBe(Symbol.for('react.element'))
  })

  test('with a document the opened viewer is a portal into document.body', () => {
    const body = { nodeType: 1 }
    globalAny.document = { body }
    const { renderer, result } = renderHook()
    mounted.push(renderer)
    act(() => {
      result.current!.openPreview('/work/project/notes.txt')
    })
    const viewer = result.current!.viewer
    expect(isPortal(viewer)).toBe(true)
    expect((viewer as unknown as { containerInfo: unknown }).containerInfo).toBe(body)
  })
})
