import { describe, expect, test } from 'bun:test'
import {
  cleanTerminalText,
  summarizeCompletionOutput,
} from '../completionSummary'

describe('completion output summaries', () => {
  test('removes terminal control sequences and joins the latest meaningful lines', () => {
    const summary = summarizeCompletionOutput([
      '\u001b[32mImplemented language selection.\u001b[0m',
      'Added Expo packaging.',
      'Esc to interrupt',
      '❯',
    ].join('\n'))

    expect(summary).toBe('Implemented language selection. Added Expo packaging.')
  })

  test('limits notification bodies and returns undefined for UI-only output', () => {
    expect(summarizeCompletionOutput('x'.repeat(300), 20)).toBe('xxxxxxxxxxxxxxxxxxx…')
    expect(summarizeCompletionOutput('────────\n❯\nCtrl+C to interrupt')).toBeUndefined()
  })

  test('removes OSC title sequences', () => {
    expect(cleanTerminalText('\u001b]0;secret-title\u0007Visible')).toBe('Visible')
  })
})
