// Contract v2: installKeyboardTrace logs one warn event when the visible area grows right after typing.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { installKeyboardTrace } from '../lib/keyboardTrace'

const gl = globalThis as unknown as Record<string, unknown>
const originals = {
  fetch: gl.fetch,
  window: gl.window,
  document: gl.document,
  Element: gl.Element,
}

class FakeElement {
  isConnected = true
  matches(selector: string) {
    return selector.includes('chat-composer-input')
  }
  closest() {
    return null
  }
  getAttribute() {
    return null
  }
  tagName = 'TEXTAREA'
}

let posts: Array<{ url: string; body: Record<string, unknown> }> = []
let docListeners: Record<string, Array<(e: unknown) => void>> = {}
let vvListeners: Array<() => void> = []
let viewport: { height: number; width: number; addEventListener: (t: string, f: () => void) => void; removeEventListener: () => void }
let dispose: (() => void) | undefined

beforeAll(() => {
  gl.Element = FakeElement
})

afterAll(() => {
  gl.fetch = originals.fetch
  gl.window = originals.window
  gl.document = originals.document
  gl.Element = originals.Element
})

afterEach(() => {
  dispose?.()
  dispose = undefined
})

function setup() {
  posts = []
  docListeners = {}
  vvListeners = []
  gl.fetch = async (url: string, init: { body: string }) => {
    posts.push({ url, body: JSON.parse(init.body) })
    return new Response('{}')
  }
  viewport = {
    height: 400,
    width: 360,
    addEventListener: (_t, f) => void vvListeners.push(f),
    removeEventListener: () => {},
  }
  gl.window = { visualViewport: viewport }
  const input = new FakeElement()
  gl.document = {
    activeElement: input,
    visibilityState: 'visible',
    addEventListener: (type: string, f: (e: unknown) => void) => {
      ;(docListeners[type] ??= []).push(f)
    },
    removeEventListener: () => {},
  }
  dispose = installKeyboardTrace()
  return input
}

const fire = (type: string, event: unknown) => docListeners[type]?.forEach((f) => f(event))
const resize = (height: number) => {
  viewport.height = height
  vvListeners.forEach((f) => f())
}

describe('installKeyboardTrace', () => {
  test('logs one warn without the typed text when the viewport grows after typing; nothing otherwise', () => {
    const input = setup()

    // Growth with no recent typing: nothing is logged.
    resize(700)
    expect(posts).toHaveLength(0)
    resize(400)

    input.isConnected = true
    fire('input', { target: input, data: 'secret-words' })
    resize(700)

    expect(posts).toHaveLength(1)
    const { body } = posts[0]!
    expect(posts[0]!.url).toContain('/api/client-log')
    expect(body.event).toBe('keyboard_closed_while_typing')
    expect(body.level).toBe('warn')
    expect(JSON.stringify(body)).not.toContain('secret-words')
    expect(body.data).toMatchObject({ stillFocused: true, inputRemoved: false })

    // The same typing does not log a second time.
    resize(400)
    resize(700)
    expect(posts).toHaveLength(1)
  })
})
