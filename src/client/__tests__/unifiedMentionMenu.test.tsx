// Batch 3 frontend tests: unified @file / @session mention parser, folder drill-down,
// pure-Chinese MentionMenu tabs, session chip submission, keyboard navigation, and slash compatibility.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary, ChatAttachment } from '@shared/acp'
import { SESSION_REFERENCE_MIME, SESSION_REFERENCE_SCHEME } from '@shared/acp'
import type { ManagedFileEntry } from '@shared/types'
import {
  applyMentionReplacement,
  detectMentionTrigger,
  filterSessionMentions,
  resolveMentionTargetDir,
} from '../lib/mentionTrigger'
import ChatComposer from '../components/chat/ChatComposer'
import { useChatStore } from '../stores/chatStore'

const gl = globalThis as unknown as Record<string, unknown>
const originalWindow = gl.window
const originalDocument = gl.document
const originalElement = gl.Element
const originalHTMLElement = gl.HTMLElement
const originalNode = gl.Node
const originalSetTimeout = globalThis.setTimeout

const textareaNode = {
  style: {} as Record<string, string>,
  scrollHeight: 24,
  value: '',
  focus() {},
  blur() {},
  setSelectionRange() {},
  addEventListener() {},
  removeEventListener() {},
}

beforeAll(() => {
  gl.Element = class Element {}
  gl.HTMLElement = class HTMLElement {}
  gl.Node = class Node {}
  gl.window = {
    innerWidth: 1024,
    innerHeight: 768,
    setTimeout: originalSetTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  }
  Object.assign(gl.window as object, {
    Element: gl.Element,
    HTMLElement: gl.HTMLElement,
    Node: gl.Node,
  })
  gl.document = {
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
})

afterAll(async () => {
  await new Promise((resolve) => originalSetTimeout(resolve, 64))
  gl.window = originalWindow
  gl.document = originalDocument
  gl.Element = originalElement
  gl.HTMLElement = originalHTMLElement
  gl.Node = originalNode
})

let renderer: TestRenderer.ReactTestRenderer | undefined

beforeEach(() => {
  useChatStore.setState({
    chats: [],
    chatsLoaded: true,
    selectedChatId: null,
  })
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  useChatStore.setState({
    chats: [],
    chatsLoaded: false,
    selectedChatId: null,
  })
})

function instanceText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : instanceText(child)))
    .join('')
}

const flushMicrotasks = () => new Promise((resolve) => originalSetTimeout(resolve, 25))

function makeEntry(
  partial: Pick<ManagedFileEntry, 'name' | 'path' | 'kind'> & Partial<ManagedFileEntry>
): ManagedFileEntry {
  return {
    size: 0,
    modifiedAt: '2026-12-30T00:00:00Z',
    hidden: false,
    ...partial,
  }
}

function makeChatSummary(overrides: Partial<AcpChatSummary> & { id: string; title: string }): AcpChatSummary {
  return {
    systemUser: 'alice',
    slot: null,
    agentId: 'claude',
    acpSessionId: null,
    cwd: '/work/demo',
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: '2026-12-30T00:00:00Z',
    updatedAt: '2026-12-30T00:00:00Z',
    ...overrides,
  }
}

function fakeKeyEvent(key: string) {
  let prevented = false
  return {
    event: {
      key,
      shiftKey: false,
      nativeEvent: { isComposing: false },
      preventDefault: () => {
        prevented = true
      },
    },
    wasPrevented: () => prevented,
  }
}

describe('Batch 3: mentionTrigger pure helpers & ChatComposer MentionMenu', () => {
  test('T6 [AC-5]: detectMentionTrigger handles start/whitespace, ignores emails, splits dirPrefix/leafQuery, and applyMentionReplacement computes nextCursor', () => {
    expect(detectMentionTrigger('@', 1)).toEqual({
      start: 0,
      end: 1,
      rawQuery: '',
      dirPrefix: '',
      leafQuery: '',
    })

    expect(detectMentionTrigger('check @src/client/Foo bar', 21)).toEqual({
      start: 6,
      end: 21,
      rawQuery: 'src/client/Foo',
      dirPrefix: 'src/client',
      leafQuery: 'Foo',
    })

    expect(detectMentionTrigger('look at @src/', 13)).toEqual({
      start: 8,
      end: 13,
      rawQuery: 'src/',
      dirPrefix: 'src',
      leafQuery: '',
    })

    // Emails and mid-word @ must not trigger.
    expect(detectMentionTrigger('email user@example.com', 22)).toBeNull()
    expect(detectMentionTrigger('foo@bar', 7)).toBeNull()

    const trigger = detectMentionTrigger('check @src/Foo end', 14)!
    expect(applyMentionReplacement('check @src/Foo end', trigger, '@src/Foo.tsx ')).toEqual({
      nextText: 'check @src/Foo.tsx  end',
      nextCursor: 19,
    })
  })

  test('T7 [AC-5]: resolveMentionTargetDir clamps inside cwd and filterSessionMentions excludes current/archived with title-first ranking', () => {
    expect(resolveMentionTargetDir('/work/demo', '')).toBe('/work/demo')
    expect(resolveMentionTargetDir('/work/demo/', 'src/client')).toBe('/work/demo/src/client')
    // Traversal attempts cannot escape above cwd.
    expect(resolveMentionTargetDir('/work/demo', '../../etc/passwd')).toBe('/work/demo/etc/passwd')
    expect(resolveMentionTargetDir('/work/demo', '../..')).toBe('/work/demo')

    const chats: AcpChatSummary[] = [
      makeChatSummary({ id: 'cur', title: 'Auth Refactor' }),
      makeChatSummary({ id: 'arch', title: 'Auth Archived', archived: true }),
      makeChatSummary({
        id: 'preview-hit',
        title: 'Build Fix',
        lastMessagePreview: 'check auth token',
      }),
      makeChatSummary({ id: 'title-contains', title: 'Fix Auth Flow', agentId: 'dsh' }),
      makeChatSummary({ id: 'title-prefix', title: 'Auth Bug', agentId: 'codex' }),
    ]

    const ranked = filterSessionMentions(chats, 'cur', 'auth')
    expect(ranked.map((c) => c.id)).toEqual(['title-prefix', 'title-contains', 'preview-hit'])
  })

  test('T8 [AC-6]: typing @ opens MentionMenu with pure-Chinese tabs (全部, 文件, 会话), no middot and no numbers', async () => {
    useChatStore.setState({
      chats: [makeChatSummary({ id: 's1', title: 'Session One', agentId: 'codex' })],
      chatsLoaded: true,
      selectedChatId: 'current-chat',
    })

    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Claude"
          configOptions={[]}
          modes={null}
          commands={[]}
          chatId="current-chat"
          systemUser="alice"
          cwd="/work/demo"
          loadMentionDirectory={async () => [
            makeEntry({ name: 'README.md', path: '/work/demo/README.md', kind: 'file', size: 100 }),
          ]}
          onSend={() => {}}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />,
        { createNodeMock: (el) => (el.type === 'textarea' ? textareaNode : null) }
      )
    })

    const input = renderer!.root.findByProps({ 'data-testid': 'chat-composer-input' })
    await act(async () => {
      input.props.onChange({ target: { value: '@', selectionStart: 1 } })
      await flushMicrotasks()
    })

    const menu = renderer!.root.findByProps({ 'data-testid': 'mention-menu' })
    expect(menu).toBeTruthy()

    const tabAll = instanceText(renderer!.root.findByProps({ 'data-testid': 'mention-tab-all' }))
    const tabFiles = instanceText(renderer!.root.findByProps({ 'data-testid': 'mention-tab-files' }))
    const tabSessions = instanceText(
      renderer!.root.findByProps({ 'data-testid': 'mention-tab-sessions' })
    )

    expect(tabAll).toBe('全部')
    expect(tabFiles).toBe('文件')
    expect(tabSessions).toBe('会话')
    for (const label of [tabAll, tabFiles, tabSessions]) {
      expect(label).not.toContain('·')
      expect(label).not.toMatch(/\d/)
    }
  })

  test('T9 [AC-6]: MentionMenu supports folder drill-down and parent directory navigation', async () => {
    const requestedDirs: string[] = []
    const dirMap: Record<string, ManagedFileEntry[]> = {
      '/work/demo': [
        makeEntry({ name: 'src', path: '/work/demo/src', kind: 'directory' }),
        makeEntry({ name: 'package.json', path: '/work/demo/package.json', kind: 'file', size: 50 }),
      ],
      '/work/demo/src': [
        makeEntry({ name: 'index.ts', path: '/work/demo/src/index.ts', kind: 'file', size: 80 }),
      ],
    }

    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Claude"
          configOptions={[]}
          modes={null}
          commands={[]}
          chatId="c1"
          systemUser="alice"
          cwd="/work/demo"
          loadMentionDirectory={async (dirPath) => {
            requestedDirs.push(dirPath)
            return dirMap[dirPath] ?? []
          }}
          onSend={() => {}}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />,
        { createNodeMock: (el) => (el.type === 'textarea' ? textareaNode : null) }
      )
    })

    const input = renderer!.root.findByProps({ 'data-testid': 'chat-composer-input' })
    await act(async () => {
      input.props.onChange({ target: { value: '@', selectionStart: 1 } })
      await flushMicrotasks()
    })

    const folderBtn = renderer!.root.findByProps({ 'data-testid': 'mention-item-folder' })
    await act(async () => {
      folderBtn.props.onClick()
      await flushMicrotasks()
    })

    expect(requestedDirs).toEqual(['/work/demo', '/work/demo/src'])
    expect(
      instanceText(renderer!.root.findByProps({ 'data-testid': 'mention-breadcrumb' }))
    ).toBe('src/')
    expect(
      renderer!.root.findByProps({ 'data-testid': 'mention-item-file' }).props['data-path']
    ).toBe('src/index.ts')

    const parentBtn = renderer!.root.findByProps({ 'data-testid': 'mention-item-parent' })
    await act(async () => {
      parentBtn.props.onClick()
      await flushMicrotasks()
    })
    expect(
      renderer!.root.findAllByProps({ 'data-testid': 'mention-breadcrumb' })
    ).toHaveLength(0)
    expect(
      renderer!.root.findByProps({ 'data-testid': 'mention-item-folder' }).props['data-path']
    ).toBe('src')
  })

  test('T10 [AC-6]: selecting a file and a session attaches file + composer-session-ref chip and passes both to onSend', async () => {
    const sentCalls: Array<{ text: string; attachments: ChatAttachment[] }> = []
    useChatStore.setState({
      chats: [
        makeChatSummary({ id: 'dsh-1', title: 'DeepSeek Plan', agentId: 'dsh' }),
      ],
      chatsLoaded: true,
      selectedChatId: 'c1',
    })

    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Claude"
          configOptions={[]}
          modes={null}
          commands={[]}
          chatId="c1"
          systemUser="alice"
          cwd="/work/demo"
          loadMentionDirectory={async () => [
            makeEntry({ name: 'app.ts', path: '/work/demo/app.ts', kind: 'file', size: 120 }),
          ]}
          onSend={(text, attachments) => {
            sentCalls.push({ text, attachments })
          }}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />,
        { createNodeMock: (el) => (el.type === 'textarea' ? textareaNode : null) }
      )
    })

    const getInput = () => renderer!.root.findByProps({ 'data-testid': 'chat-composer-input' })

    // Select file item
    await act(async () => {
      getInput().props.onChange({ target: { value: 'Check @app', selectionStart: 10 } })
      await flushMicrotasks()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'mention-item-file' }).props.onClick()
      await flushMicrotasks()
    })
    expect(getInput().props.value).toBe('Check @app.ts ')

    // Select session item
    await act(async () => {
      const next = `${getInput().props.value}@Deep`
      getInput().props.onChange({ target: { value: next, selectionStart: next.length } })
      await flushMicrotasks()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'mention-item-session' }).props.onClick()
      await flushMicrotasks()
    })

    const sessionChip = renderer!.root.findByProps({ 'data-testid': 'composer-session-ref' })
    expect(instanceText(sessionChip)).toContain('DeepSeek Plan')
    expect(instanceText(sessionChip)).toContain('只读引用')

    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'chat-send-button' }).props.onClick()
      await flushMicrotasks()
    })

    expect(sentCalls).toHaveLength(1)
    expect(sentCalls[0]!.text).toBe('Check @app.ts @DeepSeek Plan')
    expect(sentCalls[0]!.attachments).toEqual([
      { id: '/work/demo/app.ts', name: 'app.ts', path: '/work/demo/app.ts' },
      {
        id: 'session:dsh-1',
        name: 'DeepSeek Plan',
        path: `${SESSION_REFERENCE_SCHEME}dsh-1`,
        mime: SESSION_REFERENCE_MIME,
      },
    ])
  })

  test('T11 [AC-6]: MentionMenu keyboard navigation (ArrowDown, ArrowUp, ArrowRight, Enter, Escape)', async () => {
    const dirMap: Record<string, ManagedFileEntry[]> = {
      '/work/demo': [
        makeEntry({ name: 'src', path: '/work/demo/src', kind: 'directory' }),
        makeEntry({ name: 'README.md', path: '/work/demo/README.md', kind: 'file', size: 42 }),
      ],
      '/work/demo/src': [
        makeEntry({ name: 'main.ts', path: '/work/demo/src/main.ts', kind: 'file', size: 99 }),
      ],
    }

    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Claude"
          configOptions={[]}
          modes={null}
          commands={[]}
          chatId="c1"
          systemUser="alice"
          cwd="/work/demo"
          loadMentionDirectory={async (dir) => dirMap[dir] ?? []}
          onSend={() => {}}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />,
        { createNodeMock: (el) => (el.type === 'textarea' ? textareaNode : null) }
      )
    })

    const getInput = () => renderer!.root.findByProps({ 'data-testid': 'chat-composer-input' })

    await act(async () => {
      getInput().props.onChange({ target: { value: '@', selectionStart: 1 } })
      await flushMicrotasks()
    })

    // ArrowDown moves selection to README.md, ArrowUp moves back to src folder.
    const down = fakeKeyEvent('ArrowDown')
    await act(async () => {
      getInput().props.onKeyDown(down.event)
    })
    expect(down.wasPrevented()).toBe(true)
    expect(
      renderer!.root.findByProps({ 'data-testid': 'mention-item-file' }).props['aria-selected']
    ).toBe(true)

    const up = fakeKeyEvent('ArrowUp')
    await act(async () => {
      getInput().props.onKeyDown(up.event)
    })
    expect(up.wasPrevented()).toBe(true)
    expect(
      renderer!.root.findByProps({ 'data-testid': 'mention-item-folder' }).props['aria-selected']
    ).toBe(true)

    // ArrowRight drills into src/
    const right = fakeKeyEvent('ArrowRight')
    await act(async () => {
      getInput().props.onKeyDown(right.event)
      await flushMicrotasks()
    })
    expect(right.wasPrevented()).toBe(true)
    expect(getInput().props.value).toBe('@src/')

    // ArrowDown past parent item to main.ts, then Enter selects it.
    await act(async () => {
      getInput().props.onKeyDown(fakeKeyEvent('ArrowDown').event)
    })
    const enterPick = fakeKeyEvent('Enter')
    await act(async () => {
      getInput().props.onKeyDown(enterPick.event)
      await flushMicrotasks()
    })
    expect(enterPick.wasPrevented()).toBe(true)
    expect(getInput().props.value).toBe('@src/main.ts ')

    // Re-open with @ and press Escape to dismiss menu.
    await act(async () => {
      const v = '@src/main.ts @'
      getInput().props.onChange({ target: { value: v, selectionStart: v.length } })
      await flushMicrotasks()
    })
    expect(renderer!.root.findAllByProps({ 'data-testid': 'mention-menu' })).toHaveLength(1)

    const esc = fakeKeyEvent('Escape')
    await act(async () => {
      getInput().props.onKeyDown(esc.event)
    })
    expect(esc.wasPrevented()).toBe(true)
    expect(renderer!.root.findAllByProps({ 'data-testid': 'mention-menu' })).toHaveLength(0)
  })

  test('T12 [AC-6]: existing slash-command menu and normal Enter-to-send continue working alongside MentionMenu', async () => {
    const sent: string[] = []
    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Claude"
          configOptions={[]}
          modes={null}
          commands={[{ name: 'status', description: 'Show status' }]}
          chatId="c1"
          systemUser="alice"
          cwd="/work/demo"
          loadMentionDirectory={async () => []}
          onSend={(text) => {
            sent.push(text)
          }}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />,
        { createNodeMock: (el) => (el.type === 'textarea' ? textareaNode : null) }
      )
    })

    const getInput = () => renderer!.root.findByProps({ 'data-testid': 'chat-composer-input' })

    // Slash menu opens and completes without opening MentionMenu.
    await act(async () => {
      getInput().props.onChange({ target: { value: '/sta', selectionStart: 4 } })
    })
    expect(renderer!.root.findAllByProps({ 'data-testid': 'slash-command-menu' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-testid': 'mention-menu' })).toHaveLength(0)

    await act(async () => {
      getInput().props.onKeyDown(fakeKeyEvent('Enter').event)
    })
    expect(getInput().props.value).toBe('/status')

    // Normal text + Enter sends message.
    await act(async () => {
      getInput().props.onChange({ target: { value: 'hello world', selectionStart: 11 } })
    })
    await act(async () => {
      getInput().props.onKeyDown(fakeKeyEvent('Enter').event)
      await flushMicrotasks()
    })
    expect(sent).toEqual(['hello world'])
  })
})
