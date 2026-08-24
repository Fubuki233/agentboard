import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import TerminalComposer from '../components/TerminalComposer'

describe('TerminalComposer stop action', () => {
  test('shows a red stop button only when an active turn has no draft', () => {
    let stopCalls = 0
    const renderer = TestRenderer.create(
      <TerminalComposer
        sessionId="session-1"
        projectPath="/workspace/project"
        systemUser="tester"
        agentType="codex"
        activeTurn
        shortcutsOpen={false}
        onShortcutsToggle={() => {}}
        onSendKey={() => {}}
        onSendMessage={() => {}}
        onStop={() => { stopCalls += 1 }}
      />
    )

    const stop = renderer.root.findByProps({
      'data-testid': 'terminal-stop-turn',
    })
    expect(stop.props.className).toContain('bg-danger')
    expect(stop.props['aria-label']).toBe('Stop current response')
    act(() => stop.props.onClick())
    expect(stopCalls).toBe(1)

    const textarea = renderer.root.findByType('textarea')
    act(() => textarea.props.onChange({
      target: { value: 'Queue this next', style: {}, scrollHeight: 40 },
    }))
    expect(renderer.root.findByProps({
      'data-testid': 'terminal-send-message',
    })).toBeTruthy()
  })
})
