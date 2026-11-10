import { describe, expect, test } from 'bun:test'
import { RESTORE_DELAY_MS, createFocusRestorer } from '../hooks/useModalFocusRestore'

function element(isTerminal: boolean) {
  const attributes = new Map<string, string>()
  const el = {
    focused: 0,
    blurred: 0,
    isConnected: true,
    classList: { contains: (name: string) => isTerminal && name === 'xterm-helper-textarea' },
    focus() { el.focused += 1; doc.activeElement = el },
    blur() { el.blurred += 1; if (doc.activeElement === el) doc.activeElement = doc.body },
    setAttribute: (name: string, value: string) => { attributes.set(name, value) },
    removeAttribute: (name: string) => { attributes.delete(name) },
    disabled: () => attributes.has('disabled'),
  }
  return el
}

const body = { body: true }
const doc: { activeElement: unknown; body: unknown } = { activeElement: body, body }

function harness() {
  const timers: Array<{ run: () => void; ms: number; cancelled: boolean }> = []
  const schedule = (run: () => void, ms: number) => {
    const timer = { run, ms, cancelled: false }
    timers.push(timer)
    return () => { timer.cancelled = true }
  }
  const flush = () => timers.filter((timer) => !timer.cancelled).forEach((timer) => timer.run())
  return { restorer: createFocusRestorer(doc, schedule), timers, flush }
}

describe('createFocusRestorer', () => {
  test('disables the focused terminal while open and returns focus to it on close', () => {
    const typing = element(true)
    typing.focus()
    const { restorer, timers, flush } = harness()
    restorer.opened()
    expect(typing.blurred).toBe(1)
    expect(typing.disabled()).toBe(true)
    doc.activeElement = body
    restorer.closed()
    expect(typing.disabled()).toBe(false)
    expect(timers[0].ms).toBe(RESTORE_DELAY_MS)
    flush()
    expect(typing.focused).toBe(2)
  })

  test('never touches a terminal that did not have focus', () => {
    const other = element(true)
    const button = element(false)
    button.focus()
    const { restorer, flush } = harness()
    restorer.opened()
    doc.activeElement = body
    restorer.closed()
    flush()
    expect(other.focused).toBe(0)
    expect(other.disabled()).toBe(false)
    expect(button.focused).toBe(2)
  })

  test('closing without having opened does nothing (a closed modal re-rendering)', () => {
    const terminal = element(true)
    doc.activeElement = body
    const { restorer, timers } = harness()
    restorer.closed()
    restorer.closed()
    expect(timers).toHaveLength(0)
    expect(terminal.focused).toBe(0)
  })

  test('does not take focus back from a pane that claimed it after close', () => {
    const typing = element(true)
    const created = element(true)
    typing.focus()
    const { restorer, flush } = harness()
    restorer.opened()
    restorer.closed()
    created.focus()
    flush()
    expect(typing.focused).toBe(1)
    expect(doc.activeElement).toBe(created)
  })

  test('reopening cancels a pending restore', () => {
    const typing = element(true)
    typing.focus()
    const { restorer, timers } = harness()
    restorer.opened()
    doc.activeElement = body
    restorer.closed()
    restorer.opened()
    expect(timers[0].cancelled).toBe(true)
  })
})
