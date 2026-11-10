/**
 * terminalPane.test.tsx - Focus wiring of one multi-terminal pane.
 * Only the selected pane may take focus; a busy background pane must not.
 * Runs isolated: it mocks the terminal and pane-connection hooks module-wide.
 */
import { afterEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { Session } from '@shared/types'

const focusCalls: string[] = []
const terminalOptions: Array<{ sessionId: string | null; focusOnAttach?: boolean }> = []
// Stable like the real hook's useRef objects.
const containerRef = { current: null }
const terminalRef = { current: { focus: () => focusCalls.push('focus'), scrollToBottom: () => {} } }

mock.module('../hooks/useTerminal', () => ({
  useTerminal: (options: { sessionId: string | null; focusOnAttach?: boolean }) => {
    terminalOptions.push(options)
    return {
      containerRef,
      terminalRef,
      setTmuxCopyMode: () => {},
      isSwitching: false,
      isInputReady: true,
      scrollback: { sessionId: '', historySize: 0, scrollPosition: 0, paneHeight: 24, appMouse: false, inCopyMode: false },
      pendingClipboardOffer: null,
      copyPendingClipboardOffer: () => {},
      dismissPendingClipboardOffer: () => {},
    }
  },
}))
mock.module('../hooks/usePaneConnection', () => ({
  usePaneConnection: () => ({
    connectionStatus: 'connected',
    connectionEpoch: 1,
    sendMessage: () => {},
    subscribe: () => () => {},
  }),
}))

const { default: TerminalPane } = await import('../components/TerminalPane')

const session: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:@1',
  projectPath: '/tmp/alpha',
  status: 'working',
  lastActivity: new Date(0).toISOString(),
  createdAt: new Date(0).toISOString(),
  source: 'managed',
}

afterEach(() => {
  focusCalls.length = 0
  terminalOptions.length = 0
})

describe('TerminalPane focus', () => {
  test('a background pane neither focuses nor asks for focus on attach', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<TerminalPane session={session} isSelected={false} systemUser="" />)
    })

    expect(focusCalls).toEqual([])
    expect(terminalOptions.at(-1)?.focusOnAttach).toBe(false)
    act(() => renderer.unmount())
  })

  test('selecting a pane focuses it and lets it keep focus after attach', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<TerminalPane session={session} isSelected={false} systemUser="" />)
    })
    act(() => {
      renderer.update(<TerminalPane session={session} isSelected systemUser="" />)
    })

    expect(focusCalls).toEqual(['focus'])
    expect(terminalOptions.at(-1)?.focusOnAttach).toBe(true)

    // Re-rendering the selected pane (e.g. new output) does not refocus it.
    act(() => {
      renderer.update(<TerminalPane session={{ ...session, status: 'waiting' }} isSelected systemUser="" />)
    })
    expect(focusCalls).toEqual(['focus'])
    act(() => renderer.unmount())
  })
})
