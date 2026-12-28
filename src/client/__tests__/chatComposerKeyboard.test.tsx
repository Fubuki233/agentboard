// Contract v1 (pinned prompt) item 5: the composer keeps the input focused (keeps the phone keyboard up).
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import ChatComposer from '../components/chat/ChatComposer'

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
const doc = {
  activeElement: null as unknown,
  addEventListener: () => {},
  removeEventListener: () => {},
}

beforeAll(() => {
  gl.Element = class Element {}
  gl.HTMLElement = class HTMLElement {}
  gl.Node = class Node {}
  gl.window = {
    innerWidth: 1024,
    innerHeight: 768,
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
  Object.assign(gl.window as object, { Element: gl.Element, HTMLElement: gl.HTMLElement, Node: gl.Node })
  gl.document = doc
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
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  doc.activeElement = null
})

// A fake element that answers closest(selector) for the simple selectors a handler may use:
// tag names, [attr], [attr="v"], [attr^="v"], [attr*="v"], .class, comma lists.
function fakeButton(attrs: Record<string, string>) {
  const matchesOne = (raw: string): boolean => {
    const sel = raw.trim()
    if (sel === 'button') return true
    if (sel.startsWith('.')) return false
    const m = sel.match(/^(?:button)?\[([\w-]+)(?:([\^*$]?=)"?([^"\]]*)"?)?\]$/)
    if (!m) return false
    const [, name, op, value] = m
    const actual = attrs[name!]
    if (actual === undefined) return false
    if (!op) return true
    if (op === '=') return actual === value
    if (op === '^=') return actual.startsWith(value!)
    if (op === '*=') return actual.includes(value!)
    return actual.endsWith(value!)
  }
  const el: Record<string, unknown> = {
    tagName: 'BUTTON',
    getAttribute: (n: string) => attrs[n] ?? null,
    matches: (selector: string) => selector.split(',').some(matchesOne),
    closest: (selector: string) => (selector.split(',').some(matchesOne) ? el : null),
  }
  return el
}

function mousedown(
  button: TestRenderer.ReactTestInstance,
  attrs: Record<string, string>
): { handled: boolean; prevented: number } {
  let node: TestRenderer.ReactTestInstance | null = button
  let handler: ((e: unknown) => void) | undefined
  while (node && !handler) {
    if (typeof node.props?.onMouseDown === 'function') handler = node.props.onMouseDown
    node = node.parent
  }
  const out = { handled: Boolean(handler), prevented: 0 }
  handler?.({
    target: fakeButton(attrs),
    currentTarget: fakeButton(attrs),
    preventDefault: () => {
      out.prevented += 1
    },
    stopPropagation: () => {},
  })
  return out
}

describe('ChatComposer keeps the keyboard up', () => {
  test('with the input focused, mousedown on send is prevented and click still sends; "+" is not intercepted', async () => {
    const sent: string[] = []
    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Agent"
          configOptions={[]}
          modes={null}
          commands={[]}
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
    const root = renderer!.root
    await act(async () => {
      root.findByProps({ 'data-testid': 'chat-composer-input' }).props.onChange({ target: { value: 'hello' } })
    })

    const send = root.findByProps({ 'data-testid': 'chat-send-button' })
    const plus = root.findByProps({ 'data-testid': 'mobile-composer-plus' })
    const sendAttrs = { 'data-testid': 'chat-send-button', type: 'button', 'aria-label': '发送消息' }
    const plusAttrs = { 'data-testid': 'mobile-composer-plus', type: 'button', 'aria-label': '添加附件与工具' }

    doc.activeElement = textareaNode
    expect(mousedown(send, sendAttrs)).toEqual({ handled: true, prevented: 1 })
    expect(mousedown(plus, plusAttrs).prevented).toBe(0)

    // Preventing mousedown must not block the click itself.
    await act(async () => {
      send.props.onClick()
      await Promise.resolve()
    })
    expect(sent).toEqual(['hello'])
  })
})
