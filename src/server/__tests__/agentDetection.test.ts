import { describe, expect, test } from 'bun:test'
import {
  INTERACTIVE_SHELL_COMMAND,
  keepShellAfterSessionCommand,
  normalizePaneStartCommand,
} from '../agentDetection'

describe('session command shell fallback', () => {
  test('keeps an agent pane alive after its launch command exits', () => {
    expect(keepShellAfterSessionCommand('codex --search')).toBe(
      'trap \':\' INT; codex --search; trap - INT; exec "${SHELL:-/bin/sh}" -i'
    )
  })

  test('does not wrap an interactive shell or an already retained command twice', () => {
    expect(keepShellAfterSessionCommand(INTERACTIVE_SHELL_COMMAND)).toBe(
      INTERACTIVE_SHELL_COMMAND
    )
    const retained = keepShellAfterSessionCommand('claude')
    expect(keepShellAfterSessionCommand(retained)).toBe(retained)
  })

  test('hides the fallback from session detection and resume metadata', () => {
    const retained = 'trap \':\' INT; codex --search; trap - INT; exec "${SHELL:-/bin/sh}" -i'
    expect(normalizePaneStartCommand(retained)).toBe('codex --search')
    expect(
      normalizePaneStartCommand(`bash -lic '${retained}'`)
    ).toBe('codex --search')
  })

  test('hides the fallback when tmux escapes $ in the pane start command', () => {
    // Raw #{pane_start_command} from tmux 3.6
    expect(
      normalizePaneStartCommand(
        '"trap \':\' INT; claude; trap - INT; exec \\"\\${SHELL:-/bin/sh}\\" -i"'
      )
    ).toBe('claude')
    // Same command after it was stored as a session launch command
    expect(
      normalizePaneStartCommand(
        'trap \':\' INT; codex --search; trap - INT; exec "\\${SHELL:-/bin/sh}" -i'
      )
    ).toBe('codex --search')
  })
})
