// The working line shows a spinner, the label and, when known, elapsed time.
import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import ChatWorkingIndicator, { formatElapsed } from '../components/chat/ChatWorkingIndicator'

/** What is read out: the bright copy of a shimmering label is hidden from assistive tech. */
function text(node: TestRenderer.ReactTestInstance): string {
  if (node.props['aria-hidden']) return ''
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('')
}

describe('formatElapsed', () => {
  test('uses seconds, then minutes, then hours', () => {
    expect(formatElapsed(-5)).toBe('0 秒')
    expect(formatElapsed(12_400)).toBe('12 秒')
    expect(formatElapsed(185_000)).toBe('3 分 5 秒')
    expect(formatElapsed(3_725_000)).toBe('1 小时 2 分')
  })
})

describe('ChatWorkingIndicator', () => {
  test('shows elapsed time from the turn start', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ChatWorkingIndicator startedAt={Date.now() - 42_000} />)
    })
    const root = renderer.root.findByProps({ 'data-testid': 'chat-working' })
    expect(text(root)).toContain('工作中')
    expect(text(root)).toContain('42 秒')
    act(() => renderer.unmount())
  })

  test('omits the time when the start is unknown', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ChatWorkingIndicator />)
    })
    const root = renderer.root.findByProps({ 'data-testid': 'chat-working' })
    expect(text(root)).toBe('工作中')
    act(() => renderer.unmount())
  })

  // Any other property is styled and painted on the main thread for every frame of a turn.
  test('the label sweep animates only transform', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ChatWorkingIndicator />)
    })
    const animated = renderer.root
      .findAll((node) => Boolean(node.props.animate))
      .map((node) => Object.keys(node.props.animate))
    expect(animated.length).toBeGreaterThan(0)
    expect(new Set(animated.flat())).toEqual(new Set(['transform']))
    act(() => renderer.unmount())
  })
})
