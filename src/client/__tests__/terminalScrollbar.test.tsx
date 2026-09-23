import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { SendClientMessage } from '@shared/types'
import TerminalScrollbar from '../components/TerminalScrollbar'

type Sent = Parameters<SendClientMessage>[0]

function render(appMouse: boolean, inCopyMode = false) {
  const sent: Sent[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <TerminalScrollbar
        sessionId="s1"
        enabled
        sendMessage={(message) => { sent.push(message) }}
        metrics={{ historySize: 11, scrollPosition: 0, paneHeight: 30, appMouse, inCopyMode }}
      />,
      { createNodeMock: () => ({ clientHeight: 300, getBoundingClientRect: () => ({ top: 0 }) }) }
    )
  })
  const track = renderer.root.findByProps({ role: 'scrollbar' })
  const key = (name: string) => act(() => {
    track.props.onKeyDown({ key: name, preventDefault() {}, stopPropagation() {} })
  })
  const pointer = (handler: string, clientY: number) => act(() => {
    track.props[handler]({
      button: 0,
      clientY,
      pointerId: 1,
      preventDefault() {},
      currentTarget: {
        getBoundingClientRect: () => ({ top: 0 }),
        setPointerCapture() {},
        releasePointerCapture() {},
        focus() {},
      },
    })
  })
  const thumbTop = () => renderer.root.findByProps({ 'data-testid': 'terminal-scrollbar-thumb' }).props.style.top
  return { sent, key, pointer, thumbTop }
}

describe('TerminalScrollbar', () => {
  test('app-owned mouse: PageUp scrolls the app with wheel reports, not tmux history', () => {
    const { sent, key } = render(true)
    key('PageUp')
    expect(sent).toEqual([{ type: 'terminal-input', sessionId: 's1', data: '\x1b[<64;1;15M'.repeat(10) }])
    key('PageDown')
    expect(sent[1]).toEqual({ type: 'terminal-input', sessionId: 's1', data: '\x1b[<65;1;15M'.repeat(10) })
  })

  test('app-owned mouse: drag jogs the app and the thumb springs back to rest', () => {
    const { sent, pointer, thumbTop } = render(true)
    const rest = thumbTop()
    pointer('onPointerDown', rest + 10)
    pointer('onPointerMove', rest - 90)
    expect(thumbTop()).toBeLessThan(rest)
    pointer('onPointerUp', rest - 90)
    expect(thumbTop()).toBe(rest)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.every((message) => message.type === 'terminal-input' && message.data.startsWith('\x1b[<64;'))).toBe(true)
  })

  test('app-owned mouse: leaves tmux copy-mode before scrolling the app', () => {
    const { sent, key } = render(true, true)
    key('PageUp')
    expect(sent).toEqual([
      { type: 'tmux-cancel-copy-mode', sessionId: 's1' },
      { type: 'terminal-input', sessionId: 's1', data: '\x1b[<64;1;15M'.repeat(10) },
    ])
  })

  test('tmux history: PageUp seeks tmux scrollback', async () => {
    const { sent, key } = render(false)
    key('PageUp')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(sent).toEqual([{ type: 'tmux-scroll-to', sessionId: 's1', position: 11 }])
  })
})
