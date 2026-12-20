import { describe, expect, test } from 'bun:test'
import { detectsBackgroundWork } from '../statusInference'
import { resolveTurnStatus } from '../turnLogStatus'

const CLAUDE_ONE_SHELL = '  ⏵⏵ auto mode on · 1 shell'
const CLAUDE_BUSY_FOOTER = '⏵⏵ auto mode on · PR #12 · 2 shells · ← 3 agents · ↓ to manage'
const CODEX_TERMINAL = '1 background terminal running · /ps to view'

describe('detectsBackgroundWork', () => {
  test.each([
    ['Claude one shell footer', CLAUDE_ONE_SHELL],
    ['Claude busy footer with PR and agents', CLAUDE_BUSY_FOOTER],
    ['Codex background terminal footer', CODEX_TERMINAL],
  ])('true for %s', (_name, footer) => {
    expect(detectsBackgroundWork(`Output line\n${footer}`)).toBe(true)
  })

  test('false for agents alone', () => {
    expect(detectsBackgroundWork('Output line\n← 18 agents')).toBe(false)
  })

  test('false for ordinary text that mentions shells', () => {
    expect(detectsBackgroundWork('installed 2 shells today')).toBe(false)
  })

  test('false for empty content', () => {
    expect(detectsBackgroundWork('')).toBe(false)
  })

  test('a footer on the fourth non-blank line from the end still counts', () => {
    const content = [CLAUDE_ONE_SHELL, 'line 2', 'line 3', 'line 4'].join('\n')
    expect(detectsBackgroundWork(content)).toBe(true)
  })

  test('a footer more than four non-blank lines above the end does not count', () => {
    const content = [CLAUDE_ONE_SHELL, 'line 2', 'line 3', 'line 4', 'line 5'].join('\n')
    expect(detectsBackgroundWork(content)).toBe(false)
  })

  test('blank lines do not count toward the four-line window', () => {
    const content = [CLAUDE_ONE_SHELL, '', 'line 2', '   ', 'line 3', '', 'line 4'].join('\n')
    expect(detectsBackgroundWork(content)).toBe(true)
  })

  test('true for Agy background command and subagent rows above trailing hint divider', () => {
    const content = [
      '● Ran 2 commands',
      '─────────────────────────────────────────────────────',
      '>',
      '─────────────────────────────────────────────────────',
      '  ● [12:46:19] docker run --rm --init ... running',
      '  ● Agent(self: qrowsfix Directory Method Fixer) ...',
      '─────────────────────────────────────────────────────',
      '  Press up to edit queued messages',
    ].join('\n')
    expect(detectsBackgroundWork(content)).toBe(true)
  })

  test('false for idle Agy footer without running tasks or subagents', () => {
    const content = [
      'Done.',
      '─────────────────────────────────────────────────────',
      '>',
      '─────────────────────────────────────────────────────',
      '  Gemini 4 Neon · Auto',
    ].join('\n')
    expect(detectsBackgroundWork(content)).toBe(false)
  })
})

describe('resolveTurnStatus with background work', () => {
  const now = 1_700_000_000_000

  test('a closed turn with background work is working', () => {
    expect(resolveTurnStatus('waiting', { open: false, writtenAt: now }, now, true)).toBe('working')
  })

  test('a closed turn without background work is waiting', () => {
    expect(resolveTurnStatus('waiting', { open: false, writtenAt: now }, now, false)).toBe('waiting')
  })

  test('background work defaults to off', () => {
    expect(resolveTurnStatus('waiting', { open: false, writtenAt: now }, now)).toBe('waiting')
  })

  test('an open turn in permission stays permission even with background work', () => {
    expect(resolveTurnStatus('permission', { open: true, writtenAt: now }, now, true)).toBe('permission')
  })
})
