import { describe, expect, test } from 'bun:test'
import { isApprovalPromptText, quickReplyKey } from '../quickReply'

describe('isApprovalPromptText', () => {
  test.each([
    'Do you want to proceed?',
    'Do you want to make this edit to a.ts?',
    'Would you like to run the following command?',
    'Approve this command',
    'Approve this change',
    'Do you want to create new-file.md?',
    'Do you want to overwrite config.json?',
  ])('matches approval prompt: %s', (text) => {
    expect(isApprovalPromptText(text)).toBe(true)
  })

  test('is case-insensitive', () => {
    expect(isApprovalPromptText('DO YOU WANT TO PROCEED?')).toBe(true)
    expect(isApprovalPromptText('approve THIS COMMAND')).toBe(true)
  })

  test('matches a prompt embedded among other output lines', () => {
    const text = ['Running tests...', 'Bash(rm -rf dist)', 'Do you want to proceed?', '> 1. Yes', '  2. No'].join(
      '\n'
    )
    expect(isApprovalPromptText(text)).toBe(true)
  })

  test('returns false for null, undefined and empty text', () => {
    expect(isApprovalPromptText(null)).toBe(false)
    expect(isApprovalPromptText(undefined)).toBe(false)
    expect(isApprovalPromptText('')).toBe(false)
  })

  test('returns false for an open question', () => {
    expect(isApprovalPromptText('Keep the old API or remove it?')).toBe(false)
  })

  test('returns false for unrelated text', () => {
    expect(isApprovalPromptText('Compiling src/index.ts... done')).toBe(false)
  })

  test('prompt within the last 12 non-trailing-blank lines matches', () => {
    // Prompt is the 12th line from the end: still inside the window.
    const filler = Array.from({ length: 11 }, (_, i) => `filler ${i}`)
    const text = ['Do you want to proceed?', ...filler].join('\n')
    expect(isApprovalPromptText(text)).toBe(true)
  })

  test('prompt quoted 13 or more lines above the end does not match', () => {
    // Prompt is the 13th line from the end: outside the window.
    const filler = Array.from({ length: 12 }, (_, i) => `filler ${i}`)
    const text = ['Do you want to proceed?', ...filler].join('\n')
    expect(isApprovalPromptText(text)).toBe(false)
  })

  test('prompt far above the end does not match', () => {
    const filler = Array.from({ length: 40 }, (_, i) => `line ${i}`)
    const text = ['Would you like to run the following command?', ...filler].join('\n')
    expect(isApprovalPromptText(text)).toBe(false)
  })

  test('trailing blank lines are ignored when counting the window', () => {
    // Same 13-line layout as above, but padded with trailing blanks.
    // Blanks must not push the prompt out of the window, so the 12-line
    // window is still measured from the last non-blank line.
    const filler = Array.from({ length: 11 }, (_, i) => `filler ${i}`)
    const text = ['Do you want to proceed?', ...filler, '', '', '', ''].join('\n')
    expect(isApprovalPromptText(text)).toBe(true)
  })

  test('trailing blank lines do not hide a prompt at the end', () => {
    expect(isApprovalPromptText('Do you want to proceed?\n\n\n')).toBe(true)
  })

  test('whitespace-only trailing lines are ignored', () => {
    expect(isApprovalPromptText('Approve this command\n   \n\t\n')).toBe(true)
  })
})

describe('quickReplyKey', () => {
  test('claude and claude-rp allow with 1 and deny with Escape', () => {
    expect(quickReplyKey('claude', 'allow')).toBe('1')
    expect(quickReplyKey('claude', 'deny')).toBe('Escape')
    expect(quickReplyKey('claude-rp', 'allow')).toBe('1')
    expect(quickReplyKey('claude-rp', 'deny')).toBe('Escape')
  })

  test('codex allows with y and denies with Escape', () => {
    expect(quickReplyKey('codex', 'allow')).toBe('y')
    expect(quickReplyKey('codex', 'deny')).toBe('Escape')
  })

  test('pi and undefined agent types have no mapping', () => {
    expect(quickReplyKey('pi', 'allow')).toBeNull()
    expect(quickReplyKey('pi', 'deny')).toBeNull()
    expect(quickReplyKey(undefined, 'allow')).toBeNull()
    expect(quickReplyKey(undefined, 'deny')).toBeNull()
  })
})
