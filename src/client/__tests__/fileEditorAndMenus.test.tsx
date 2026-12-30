import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { DockviewApi, DockviewPanelApi } from 'dockview-react'

interface MockMonacoProps {
  value: string
  filePath: string
  line?: number
  readOnly?: boolean
  onChange?: (next: string) => void
  onSave?: () => void
  diffOriginalValue?: string | null
}

let latestMonacoProps: MockMonacoProps | null = null

mock.module('../components/MonacoFilePreview', () => ({
  default: (props: MockMonacoProps) => {
    latestMonacoProps = props
    return (
      <pre
        data-testid={props.diffOriginalValue != null ? 'mock-monaco-diff' : 'mock-monaco'}
        data-path={props.filePath}
        data-line={props.line}
        data-readonly={props.readOnly ? 'true' : 'false'}
        data-diff-original={props.diffOriginalValue ?? undefined}
      >
        {props.value}
      </pre>
    )
  },
}))

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const {
  closeAllTabs,
  closeSavedTabs,
  closeTabsToRight,
  splitTabRight,
} = await import('../components/workspaceHooks')
const { buildFileTabMenuEntries } = await import('../lib/fileTabMenu')
const { formatEditorChatSnippet } = await import('../lib/chatPromptInsert')
const { buildSessionMenu } = await import('../lib/sessionMenu')
const { default: FileTab, registerFileTabSaveHandler } = await import('../components/FileTab')
const { default: FilePreviewContent } = await import('../components/FilePreviewContent')

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalFetch = globalThis.fetch
const mounted: TestRenderer.ReactTestRenderer[] = []

beforeAll(async () => {
  await i18n.changeLanguage('en')
  globalAny.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis
  globalAny.document = {
    body: {
      nodeType: 1,
      tagName: 'BODY',
      children: [],
      createNodeMock: () => ({
        focus: () => {},
        contains: () => false,
        getBoundingClientRect: () => ({ width: 200, height: 300, top: 0, left: 0, right: 200, bottom: 300 }),
      }),
    } as unknown as HTMLElement,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

afterEach(() => {
  globalThis.fetch = originalFetch
  latestMonacoProps = null
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
})

function makePanel(id: string, dirty = false) {
  const close = mock(() => {})
  return {
    id,
    params: { dirty },
    api: { id, close },
    close,
  }
}

describe('workspaceHooks pure tab helpers', () => {
  test('closeTabsToRight, closeAllTabs, closeSavedTabs, and splitTabRight act on expected panels', () => {
    const p1 = makePanel('p1', true)
    const p2 = makePanel('p2', false)
    const p3 = makePanel('p3', true)
    const p4 = makePanel('p4', false)
    const group = { id: 'g1', panels: [p1, p2, p3, p4] }

    const moveTo = mock((_opts: { group: unknown }) => {})
    const api = {
      id: 'p2',
      group,
      moveTo,
    } as unknown as DockviewPanelApi

    closeTabsToRight(api)
    expect(p1.close).not.toHaveBeenCalled()
    expect(p2.close).not.toHaveBeenCalled()
    expect(p3.close).toHaveBeenCalledTimes(1)
    expect(p4.close).toHaveBeenCalledTimes(1)

    for (const p of [p1, p2, p3, p4]) p.close.mockClear()
    closeSavedTabs(api, (panel) => Boolean(panel.params?.dirty))
    expect(p1.close).not.toHaveBeenCalled()
    expect(p2.close).toHaveBeenCalledTimes(1)
    expect(p3.close).not.toHaveBeenCalled()
    expect(p4.close).toHaveBeenCalledTimes(1)

    for (const p of [p1, p2, p3, p4]) p.close.mockClear()
    closeAllTabs(api)
    expect(p1.close).toHaveBeenCalledTimes(1)
    expect(p2.close).toHaveBeenCalledTimes(1)
    expect(p3.close).toHaveBeenCalledTimes(1)
    expect(p4.close).toHaveBeenCalledTimes(1)

    const rightGroup = { id: 'g2' }
    const addGroup = mock(() => rightGroup)
    const containerApi = { addGroup } as unknown as DockviewApi
    splitTabRight(api, containerApi)
    expect(addGroup).toHaveBeenCalledWith({ referenceGroup: group, direction: 'right' })
    expect(moveTo).toHaveBeenCalledWith({ group: rightGroup })
  })
})

describe('fileTabMenu and FileTab dirty indicator & context menu', () => {
  test('buildFileTabMenuEntries exposes all 12 VS Code entries and FileTab renders dirty dot & context menu', async () => {
    const noop = () => {}
    const entriesWithKeepOpen = buildFileTabMenuEntries({
      close: noop,
      closeOthers: noop,
      closeRight: noop,
      closeSaved: noop,
      closeAll: noop,
      copyPath: noop,
      copyRelativePath: noop,
      addToChat: noop,
      revealInExplorer: noop,
      download: noop,
      keepOpen: noop,
      splitRight: noop,
      canCloseOthers: false,
      canCloseRight: false,
      canCloseSaved: true,
    })

    const labels = entriesWithKeepOpen
      .filter((e): e is Exclude<typeof e, 'separator'> => e !== 'separator')
      .map((e) => e.label)
    expect(labels).toEqual([
      '关闭',
      '关闭其他',
      '关闭右侧',
      '关闭已保存',
      '关闭全部',
      '复制路径',
      '复制相对路径',
      '添加到当前聊天',
      '在文件树中定位',
      '下载文件',
      '保持打开',
      '向右分屏',
    ])

    const entriesWithoutKeepOpen = buildFileTabMenuEntries({
      close: noop,
      closeOthers: noop,
      closeRight: noop,
      closeSaved: noop,
      closeAll: noop,
      copyPath: noop,
      copyRelativePath: noop,
      addToChat: noop,
      download: noop,
      splitRight: noop,
    })
    expect(
      entriesWithoutKeepOpen
        .filter((e): e is Exclude<typeof e, 'separator'> => e !== 'separator')
        .some((e) => e.label === '保持打开')
    ).toBe(false)

    // Render FileTab with dirty=true and preview=true
    const closeSpy = mock(() => {})
    const tabApi = {
      id: 'tab-1',
      group: { panels: [{ id: 'tab-1', params: { dirty: true } }] },
      close: closeSpy,
      updateParameters: mock(() => {}),
    }
    const containerApi = {
      getPanel: (id: string) => (id === 'tab-1' ? tabApi : undefined),
      addGroup: mock(() => ({ id: 'g-right' })),
    }
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <FileTab
          api={tabApi as never}
          containerApi={containerApi as never}
          tabLocation="header"
          params={{
            kind: 'file',
            sessionId: 's1',
            systemUser: 'zyh',
            path: '/repo/src/app.ts',
            preview: true,
            dirty: true,
          }}
        />,
        {
          createNodeMock: () => ({
            getBoundingClientRect: () => ({ width: 180, height: 320 }),
            focus: () => {},
            contains: () => false,
          }),
        }
      )
    })
    mounted.push(renderer)

    expect(renderer.root.findAllByProps({ 'data-testid': 'file-tab-dirty' })).toHaveLength(1)

    // Right-click opens ExplorerContextMenu with menu items
    const tabNode = renderer.root.findByProps({ 'data-testid': 'file-tab' })
    act(() => {
      tabNode.props.onContextMenu({ preventDefault: () => {}, clientX: 100, clientY: 80 })
    })
    const textOf = (node: ReactTestInstance): string =>
      node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('')
    const menuItems = renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem')
    expect(menuItems).toHaveLength(12)
    expect(menuItems.map(textOf)).toContain('保持打开')
    expect(menuItems.map(textOf)).toContain('向右分屏')

    // Closing a dirty tab opens confirmation dialog and Save & Close invokes registered save handler
    const saveMock = mock(async () => true)
    registerFileTabSaveHandler('tab-1', saveMock)
    const closeBtn = renderer.root.findByProps({ 'data-testid': 'file-tab-close' })
    act(() => {
      closeBtn.props.onClick({ stopPropagation: () => {} })
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'file-dirty-close-dialog' })).toHaveLength(1)
    expect(closeSpy).not.toHaveBeenCalled()

    await act(async () => {
      await renderer.root.findByProps({ 'data-testid': 'file-dirty-save' }).props.onClick()
      await Promise.resolve()
    })
    expect(saveMock).toHaveBeenCalledTimes(1)
    expect(closeSpy).toHaveBeenCalledTimes(1)
    registerFileTabSaveHandler('tab-1', null)
  })

  test('MonacoFilePreview loads Monaco contextmenu/clipboard/find/multicursor contributions and enables contextmenu', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const source = fs.readFileSync(
      path.resolve(import.meta.dir, '../components/MonacoFilePreview.tsx'),
      'utf8'
    )
    expect(source).toContain('monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js')
    expect(source).toContain('monaco-editor/editor/contrib/clipboard/browser/clipboard.js')
    expect(source).toContain('monaco-editor/editor/contrib/find/browser/findController.js')
    expect(source).toContain('monaco-editor/editor/contrib/multicursor/browser/multicursor.js')
    expect(source).toContain('contextmenu: true')
    expect(source).toContain('fixedOverflowWidgets: true')
  })
})

describe('chatPromptInsert and sessionMenu', () => {
  test('formatEditorChatSnippet builds @path / @path:Lstart-Lend prompts and buildSessionMenu includes closeRight/closeAll/splitRight', () => {
    expect(
      formatEditorChatSnippet({
        path: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        action: 'add',
      })
    ).toBe('@src/index.ts ')

    expect(
      formatEditorChatSnippet({
        path: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        selectionText: 'const x = 1',
        startLine: 10,
        endLine: 12,
        action: 'explain',
      })
    ).toBe('请解释 @src/index.ts:L10-L12 中的代码：\n```\nconst x = 1\n```')

    expect(
      formatEditorChatSnippet({
        path: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        selectionText: 'return x',
        startLine: 5,
        endLine: 5,
        action: 'review',
      })
    ).toBe('请审查 @src/index.ts:L5 中的代码，指出潜在问题与改进建议：\n```\nreturn x\n```')

    expect(
      formatEditorChatSnippet({
        path: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        startLine: 3,
        endLine: 7,
        action: 'copy_location',
      })
    ).toBe('src/index.ts:3-7')

    const noop = () => {}
    const groups = buildSessionMenu({
      closeTab: noop,
      closeOthers: noop,
      closeRight: noop,
      closeAll: noop,
      splitRight: noop,
      rename: noop,
    })
    expect(groups[0]?.map((item) => item.id)).toEqual([
      'closeTab',
      'closeOthers',
      'closeRight',
      'closeAll',
      'splitRight',
    ])
    expect(groups[0]?.map((item) => item.labelKey)).toEqual([
      'workspace.closeTab',
      'workspace.closeOthers',
      'workspace.closeRight',
      'workspace.closeAll',
      'workspace.splitRight',
    ])
  })
})

describe('FilePreviewContent editing and 409 conflict resolution', () => {
  beforeEach(() => {
    latestMonacoProps = null
  })

  test('variant="tab" enables editing, tracks dirty state, and saves via PUT /api/files/content with expectedMtimeMs', async () => {
    const putCalls: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/files/resolve')) {
        return new Response(JSON.stringify({ path: '/work/app.ts', name: 'app.ts', type: 'file' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/api/files/preview')) {
        return new Response('const v = 1\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Agentboard-File-Mtime-Ms': '1700000000100',
          },
        })
      }
      if (url.includes('/api/files/content') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        putCalls.push(body)
        return new Response(
          JSON.stringify({ ok: true, path: '/work/app.ts', mtimeMs: 1700000000500, size: 12 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const dirtyEvents: boolean[] = []
    const actionsSlot = { nodeType: 1, tagName: 'DIV', children: [] } as unknown as HTMLElement
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/app.ts"
          variant="tab"
          actionsSlot={actionsSlot}
          onDirtyChange={(d) => dirtyEvents.push(d)}
        />
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    mounted.push(renderer)

    expect(latestMonacoProps?.readOnly).toBe(false)
    expect(latestMonacoProps?.value).toBe('const v = 1\n')
    expect(dirtyEvents.at(-1)).toBe(false)

    await act(async () => {
      latestMonacoProps?.onChange?.('const v = 2\n')
      await Promise.resolve()
    })
    expect(dirtyEvents.at(-1)).toBe(true)

    const saveBtn = renderer.root.findByProps({ 'data-testid': 'file-save' })
    await act(async () => {
      saveBtn.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(putCalls).toHaveLength(1)
    expect(putCalls[0]).toMatchObject({
      sessionId: 's1',
      systemUser: 'zyh',
      path: '/work/app.ts',
      content: 'const v = 2\n',
      expectedMtimeMs: 1700000000100,
      force: false,
    })
    expect(dirtyEvents.at(-1)).toBe(false)
  })

  test('409 Conflict exposes Compare diff mode, Overwrite (force: true), and Revert', async () => {
    const putCalls: Array<Record<string, unknown>> = []
    let failWithConflict = true
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/files/resolve')) {
        return new Response(JSON.stringify({ path: '/work/notes.ts', name: 'notes.ts', type: 'file' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/api/files/preview')) {
        return new Response('original\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Agentboard-File-Mtime-Ms': '1000',
          },
        })
      }
      if (url.includes('/api/files/content') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        putCalls.push(body)
        if (failWithConflict && body.force !== true) {
          return new Response(
            JSON.stringify({
              error: 'conflict',
              message: 'modified on disk',
              diskMtimeMs: 2000,
              diskContent: 'disk version\n',
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response(
          JSON.stringify({ ok: true, path: '/work/notes.ts', mtimeMs: 3000, size: 10 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/notes.ts"
          variant="tab"
        />
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    mounted.push(renderer)

    await act(async () => {
      latestMonacoProps?.onChange?.('my draft\n')
    })

    // Trigger save -> 409 Conflict
    await act(async () => {
      latestMonacoProps?.onSave?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderer.root.findAllByProps({ 'data-testid': 'file-conflict-banner' })).toHaveLength(1)

    // Compare toggles Monaco diff view with diskContent as original and draft as editable value
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'file-conflict-compare' }).props.onClick()
    })
    expect(latestMonacoProps?.diffOriginalValue).toBe('disk version\n')
    expect(latestMonacoProps?.value).toBe('my draft\n')
    expect(latestMonacoProps?.readOnly).toBe(false)

    // Revert adopts diskContent and clears banner + diff mode
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'file-conflict-revert' }).props.onClick()
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'file-conflict-banner' })).toHaveLength(0)
    expect(latestMonacoProps?.diffOriginalValue).toBeNull()
    expect(latestMonacoProps?.value).toBe('disk version\n')

    // Edit again, hit conflict, then Overwrite with force: true
    await act(async () => {
      latestMonacoProps?.onChange?.('forced draft\n')
    })
    await act(async () => {
      latestMonacoProps?.onSave?.()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'file-conflict-banner' })).toHaveLength(1)

    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'file-conflict-overwrite' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(putCalls.at(-1)?.force).toBe(true)
    expect(putCalls.at(-1)?.content).toBe('forced draft\n')
    expect(renderer.root.findAllByProps({ 'data-testid': 'file-conflict-banner' })).toHaveLength(0)
  })

  test('variant="dialog" and truncated files remain read-only', async () => {
    const setupFetch = (truncated: boolean) => {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/files/resolve')) {
          return new Response(JSON.stringify({ path: '/work/big.ts', name: 'big.ts', type: 'file' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response('content\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Agentboard-Preview-Truncated': truncated ? 'true' : 'false',
            'X-Agentboard-File-Mtime-Ms': '1000',
          },
        })
      }) as unknown as typeof fetch
    }

    // Dialog variant -> readOnly: true
    setupFetch(false)
    let dialogRenderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      dialogRenderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/big.ts"
          variant="dialog"
        />
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    mounted.push(dialogRenderer)
    expect(latestMonacoProps?.readOnly).toBe(true)
    expect(latestMonacoProps?.onSave).toBeUndefined()

    // Tab variant with truncated header -> readOnly: true
    setupFetch(true)
    let tabRenderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      tabRenderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/big.ts"
          variant="tab"
          actionsSlot={{ nodeType: 1, tagName: 'DIV', children: [] } as unknown as HTMLElement}
        />
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    mounted.push(tabRenderer)
    expect(latestMonacoProps?.readOnly).toBe(true)
    expect(latestMonacoProps?.onSave).toBeUndefined()
    expect(tabRenderer.root.findAllByProps({ 'data-testid': 'file-save' })).toHaveLength(0)
  })
})
