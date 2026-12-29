// Contract v1 (pinned prompt) items 1 and 2: pinnedPromptId / promptText and <PinnedPrompt />.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ChatMessage } from '@shared/acp'

const gl = globalThis as unknown as Record<string, unknown>
const originalLocalStorage = gl.localStorage
const hadLocalStorage = 'localStorage' in gl
const originalIO = gl.IntersectionObserver
const originalSetTimeout = globalThis.setTimeout
const storage = new Map<string, string>()

let pinnedPromptId: typeof import('../lib/pinnedPrompt').pinnedPromptId
let promptText: typeof import('../lib/pinnedPrompt').promptText
let PinnedPrompt: typeof import('../components/chat/PinnedPrompt').default
let usePinnedPromptStore: typeof import('../stores/pinnedPromptStore').usePinnedPromptStore

beforeAll(async () => {
  gl.localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear(),
    key: (i: number) => Array.from(storage.keys())[i] ?? null,
    get length() {
      return storage.size
    },
  }
  ;({ pinnedPromptId, promptText } = await import('../lib/pinnedPrompt'))
  PinnedPrompt = (await import('../components/chat/PinnedPrompt')).default
  ;({ usePinnedPromptStore } = await import('../stores/pinnedPromptStore'))
})

afterAll(() => {
  if (hadLocalStorage) gl.localStorage = originalLocalStorage
  else delete gl.localStorage
  gl.IntersectionObserver = originalIO
})

let renderer: TestRenderer.ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  gl.IntersectionObserver = originalIO
  storage.clear()
  usePinnedPromptStore.setState({ collapsed: false })
})

describe('pinnedPromptId / promptText', () => {
  test('picks the last prompt above, yields to any visible prompt, formats the text', () => {
    const places = (entries: Record<string, [boolean, boolean]>) =>
      new Map(Object.entries(entries).map(([id, [above, visible]]) => [id, { above, visible }]))
    const order = ['a', 'b', 'c']

    expect(pinnedPromptId(order, places({ a: [true, false], b: [true, false], c: [false, false] }))).toBe('b')
    expect(pinnedPromptId(order, places({ a: [false, false], b: [false, false], c: [false, false] }))).toBeNull()
    expect(pinnedPromptId(order, places({ a: [true, false], b: [false, true], c: [false, false] }))).toBeNull()
    expect(pinnedPromptId([], new Map())).toBeNull()

    expect(promptText({ content: '  hello \n', attachments: [] })).toBe('hello')
    expect(
      promptText({
        content: '  ',
        attachments: [
          { id: '1', name: 'a.png', path: '/x/a.png' },
          { id: '2', name: 'b.txt', path: '/x/b.txt' },
        ],
      })
    ).toBe('a.png、b.txt')
    expect(promptText({ content: '', attachments: undefined })).toBe('')
  })
})

interface FakeEl {
  id: string
  getAttribute: (name: string) => string | null
  dataset: { chatMessageId: string }
}

const COLLAPSE_MARGIN = '-40px 0px 1000000px 0px'
const VISIBLE_MARGIN = '-40px 0px 0px 0px'

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  observed: FakeEl[] = []
  disconnected = false
  constructor(
    public callback: (entries: Array<{ target: FakeEl; isIntersecting: boolean }>) => void,
    public options: { rootMargin?: string } = {}
  ) {
    FakeIntersectionObserver.instances.push(this)
  }
  observe(el: FakeEl) {
    this.observed.push(el)
  }
  unobserve(el: FakeEl) {
    this.observed = this.observed.filter((e) => e !== el)
  }
  disconnect() {
    this.disconnected = true
    this.observed = []
  }
  takeRecords() {
    return []
  }
}

function fakeEl(id: string): FakeEl {
  return {
    id,
    getAttribute: (name) => (name === 'data-chat-message-id' ? id : null),
    dataset: { chatMessageId: id },
  }
}

function msg(id: string, role: ChatMessage['role'], content: string): ChatMessage {
  return { id, chatId: 'c1', role, content, parts: [], createdAt: '2026-12-29T00:00:00Z' }
}

function text(node: TestRenderer.ReactTestInstance): string {
  return node.children.map((c) => (typeof c === 'string' ? c : text(c))).join('')
}

// Reports, to every live observer with the given margin, that these ids intersect (others do not).
function deliver(margin: string, intersecting: string[]) {
  for (const io of FakeIntersectionObserver.instances) {
    if (io.disconnected || io.options.rootMargin !== margin) continue
    const entries = io.observed.map((target) => ({ target, isIntersecting: intersecting.includes(target.id) }))
    if (entries.length) io.callback(entries)
  }
}

const messages = [
  msg('u1', 'user', 'first prompt'),
  msg('a1', 'assistant', 'answer'),
  msg('u2', 'user', 'second prompt'),
]

async function mount() {
  FakeIntersectionObserver.instances = []
  gl.IntersectionObserver = FakeIntersectionObserver
  const scrollRef = {
    current: {
      querySelectorAll: (selector: string) =>
        selector.includes('data-chat-message-id') ? messages.map((m) => fakeEl(m.id)) : [],
    },
  }
  await act(async () => {
    renderer = TestRenderer.create(
      <PinnedPrompt scrollRef={scrollRef as never} messages={messages} />
    )
    await new Promise((r) => originalSetTimeout(r, 20))
  })
  // u1 scrolled out above the viewport, u2 still on screen: nothing is pinned.
  await act(async () => {
    deliver(COLLAPSE_MARGIN, ['u2'])
    deliver(VISIBLE_MARGIN, ['u2'])
  })
  expect(renderer!.root.findAllByProps({ 'data-testid': 'chat-pinned-prompt' })).toHaveLength(0)
  // u2 moved below the screen (not above, not visible): u1 is pinned.
  await act(async () => {
    deliver(COLLAPSE_MARGIN, ['u2'])
    deliver(VISIBLE_MARGIN, [])
  })
}

const byId = (id: string) => renderer!.root.findAllByProps({ 'data-testid': id })

describe('PinnedPrompt', () => {
  test('shows the scrolled-out prompt, collapses to an expand button (persisted), expands again', async () => {
    await mount()
    const margins = FakeIntersectionObserver.instances.map((io) => io.options.rootMargin)
    expect(margins).toContain(COLLAPSE_MARGIN)
    expect(margins).toContain(VISIBLE_MARGIN)

    expect(text(byId('chat-pinned-prompt')[0]!)).toContain('first prompt')
    expect(text(byId('chat-pinned-prompt')[0]!)).not.toContain('second prompt')
    expect(byId('chat-pinned-prompt-expand')).toHaveLength(0)

    await act(async () => {
      byId('chat-pinned-prompt-collapse')[0]!.props.onClick({ stopPropagation: () => {} })
    })
    expect(byId('chat-pinned-prompt')).toHaveLength(0)
    expect(byId('chat-pinned-prompt-expand').length).toBeGreaterThan(0)
    expect(usePinnedPromptStore.getState().collapsed).toBe(true)
    expect(storage.get('agentboard-pinned-prompt') ?? '').toContain('"collapsed":true')

    await act(async () => {
      byId('chat-pinned-prompt-expand')[0]!.props.onClick({ stopPropagation: () => {} })
    })
    expect(usePinnedPromptStore.getState().collapsed).toBe(false)
    expect(text(byId('chat-pinned-prompt')[0]!)).toContain('first prompt')
  })

  test('an earlier prompt that is not mounted counts as scrolled out above and is pinned', async () => {
    const all = [
      msg('u1', 'user', 'unmounted prompt'),
      msg('a1', 'assistant', 'answer'),
      msg('u2', 'user', 'mounted prompt'),
      msg('a2', 'assistant', 'second answer'),
    ]
    // Only the messages from a1 on are in the DOM; u1 sits above the window.
    const mountedIds = ['a1', 'u2', 'a2']
    FakeIntersectionObserver.instances = []
    gl.IntersectionObserver = FakeIntersectionObserver
    const scrollRef = {
      current: {
        querySelectorAll: (selector: string) =>
          selector.includes('data-chat-message-id') ? mountedIds.map((id) => fakeEl(id)) : [],
      },
    }
    await act(async () => {
      renderer = TestRenderer.create(<PinnedPrompt scrollRef={scrollRef as never} messages={all} />)
      await new Promise((r) => originalSetTimeout(r, 20))
    })
    // u2 is on screen: nothing is pinned.
    await act(async () => {
      deliver(COLLAPSE_MARGIN, ['u2'])
      deliver(VISIBLE_MARGIN, ['u2'])
    })
    expect(byId('chat-pinned-prompt')).toHaveLength(0)
    // u2 is below the screen, so the prompt above the window is the one being answered.
    await act(async () => {
      deliver(COLLAPSE_MARGIN, ['u2'])
      deliver(VISIBLE_MARGIN, [])
    })
    expect(text(byId('chat-pinned-prompt')[0]!)).toContain('unmounted prompt')
  })

  test('renders nothing and does not throw without IntersectionObserver', async () => {
    delete gl.IntersectionObserver
    const scrollRef = { current: { querySelectorAll: () => messages.map((m) => fakeEl(m.id)) } }
    await act(async () => {
      renderer = TestRenderer.create(
        <PinnedPrompt scrollRef={scrollRef as never} messages={messages} />
      )
      await new Promise((r) => originalSetTimeout(r, 20))
    })
    expect(byId('chat-pinned-prompt')).toHaveLength(0)
    expect(byId('chat-pinned-prompt-expand')).toHaveLength(0)
  })
})
