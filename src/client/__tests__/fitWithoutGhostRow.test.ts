import { describe, expect, mock, test } from 'bun:test'
import type { Terminal } from '@xterm/xterm'
import { fitWithoutGhostRow } from '../hooks/useTerminal'

function fakeTerminal(baseY: number) {
  const clear = mock(() => {})
  const terminal = { buffer: { active: { baseY } }, clear } as unknown as Pick<Terminal, 'buffer' | 'clear'>
  return { terminal, clear }
}

describe('fitWithoutGhostRow', () => {
  test('clears the phantom base line that rewrapping leaves behind', () => {
    const { terminal, clear } = fakeTerminal(1)
    const fit = mock(() => {})
    fitWithoutGhostRow(terminal, { fit })
    expect(fit).toHaveBeenCalledTimes(1)
    expect(clear).toHaveBeenCalledTimes(1)
  })

  test('leaves a healthy buffer alone', () => {
    const { terminal, clear } = fakeTerminal(0)
    fitWithoutGhostRow(terminal, { fit: mock(() => {}) })
    expect(clear).not.toHaveBeenCalled()
  })
})
