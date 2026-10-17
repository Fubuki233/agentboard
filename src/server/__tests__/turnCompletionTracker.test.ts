import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classifyLogLine, TurnCompletionTracker } from '../turnCompletionTracker'

const dirs: string[] = []
function tempLog(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-log-'))
  dirs.push(dir)
  const logPath = path.join(dir, 'session.jsonl')
  fs.writeFileSync(logPath, '')
  return logPath
}
const line = (entry: unknown) => `${JSON.stringify(entry)}\n`
const claudePrompt = line({ type: 'user', message: { content: 'hi' } })
const claudeEnd = line({ type: 'assistant', message: { stop_reason: 'end_turn' } })
const claudeDuration = line({ type: 'system', subtype: 'turn_duration', durationMs: 5 })

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('classifyLogLine', () => {
  test('recognizes Claude and Codex turn markers', () => {
    expect(classifyLogLine(claudePrompt)).toBe('open')
    expect(classifyLogLine(line({ type: 'user', isMeta: true }))).toBeNull()
    expect(classifyLogLine(claudeEnd)).toBe('end')
    expect(classifyLogLine(line({ type: 'assistant', message: { stop_reason: 'tool_use' } }))).toBe('open')
    expect(classifyLogLine(claudeDuration)).toBe('end')
    expect(classifyLogLine(line({ type: 'event_msg', payload: { type: 'task_started' } }))).toBe('open')
    expect(classifyLogLine(line({ type: 'event_msg', payload: { type: 'task_complete' } }))).toBe('end')
    expect(classifyLogLine('{"type": broken')).toBeNull()
  })
})

describe('classifyLogLine turn boundaries', () => {
  const userText = (content: unknown, extra: Record<string, unknown> = {}) =>
    line({ type: 'user', message: { content }, ...extra })

  test('only typed prompts open a Claude turn', () => {
    expect(classifyLogLine(userText([{ type: 'text', text: 'fix it' }]))).toBe('open')
    expect(classifyLogLine(userText('<task-notification>done</task-notification>'))).toBe('open')
    expect(classifyLogLine(userText([{ type: 'tool_result', content: 'ok' }]))).toBeNull()
    expect(classifyLogLine(userText('summary', { isCompactSummary: true }))).toBeNull()
    expect(classifyLogLine(userText('<command-name>/model</command-name>'))).toBeNull()
    expect(classifyLogLine(userText('<local-command-stdout>ok</local-command-stdout>'))).toBeNull()
    expect(classifyLogLine(userText('<bash-input>ls</bash-input>'))).toBeNull()
    expect(classifyLogLine(userText('<bash-stdout>a</bash-stdout>'))).toBeNull()
    expect(classifyLogLine(userText('hi', { isSidechain: true }))).toBeNull()
  })

  test('interrupts, API errors and Codex aborts end a turn', () => {
    expect(classifyLogLine(userText([{ type: 'text', text: '[Request interrupted by user]' }]))).toBe('end')
    expect(classifyLogLine(userText('[Request interrupted by user for tool use]'))).toBe('end')
    expect(classifyLogLine(line({ type: 'assistant', isApiErrorMessage: true, message: {} }))).toBe('end')
    expect(classifyLogLine(line({ type: 'event_msg', payload: { type: 'turn_aborted' } }))).toBe('end')
  })

  test('assistant output keeps a turn open unless it is a subagent line', () => {
    expect(classifyLogLine(line({ type: 'assistant', message: { stop_reason: null } }))).toBe('open')
    expect(classifyLogLine(line({ type: 'assistant', isSidechain: true, message: { stop_reason: 'end_turn' } }))).toBeNull()
  })
})

describe('TurnCompletionTracker turn state', () => {
  test('is unknown until polled and when the log holds no marker', () => {
    const logPath = tempLog()
    const tracker = new TurnCompletionTracker()
    expect(tracker.turn(logPath)).toBeNull()
    fs.appendFileSync(logPath, line({ type: 'summary' }))
    tracker.poll(logPath)
    expect(tracker.turn(logPath)).toBeNull()
  })

  test('takes the state of an unseen log from its latest marker', () => {
    const closed = tempLog()
    fs.appendFileSync(closed, claudePrompt + claudeEnd + line({ type: 'summary' }))
    const open = tempLog()
    fs.appendFileSync(open, claudePrompt + claudeEnd + claudePrompt)
    const tracker = new TurnCompletionTracker()
    tracker.poll(closed)
    tracker.poll(open)
    expect(tracker.turn(closed)?.open).toBe(false)
    expect(tracker.turn(open)?.open).toBe(true)
    expect(tracker.turn(open)?.writtenAt).toBe(fs.statSync(open).mtimeMs)
  })

  test('skips the partial first line when scanning a large log tail', () => {
    const logPath = tempLog()
    const filler = line({ type: 'progress', data: 'x'.repeat(600 * 1024) })
    fs.appendFileSync(logPath, claudePrompt + claudeEnd + filler + line({ type: 'summary' }))
    const tracker = new TurnCompletionTracker()
    tracker.poll(logPath)
    expect(tracker.turn(logPath)).toBeNull()
  })

  test('follows appended markers and does not re-report a closed turn', () => {
    const logPath = tempLog()
    fs.appendFileSync(logPath, claudePrompt + claudeEnd)
    const tracker = new TurnCompletionTracker()
    tracker.poll(logPath)
    fs.appendFileSync(logPath, claudeDuration)
    expect(tracker.poll(logPath)).toBe(0)

    fs.appendFileSync(logPath, claudePrompt)
    tracker.poll(logPath)
    expect(tracker.turn(logPath)?.open).toBe(true)
    fs.appendFileSync(logPath, line({ type: 'user', message: { content: '[Request interrupted by user]' } }))
    expect(tracker.poll(logPath)).toBe(1)
    expect(tracker.turn(logPath)?.open).toBe(false)
  })
})

describe('TurnCompletionTracker', () => {
  test('primes on first poll without replaying existing turns', () => {
    const logPath = tempLog()
    fs.appendFileSync(logPath, claudePrompt + claudeEnd)
    const tracker = new TurnCompletionTracker()
    expect(tracker.poll(logPath)).toBe(0)
    expect(tracker.offset(logPath)).toBe(fs.statSync(logPath).size)
  })

  test('reports each turn once even with both end markers', () => {
    const logPath = tempLog()
    const tracker = new TurnCompletionTracker()
    tracker.poll(logPath)

    fs.appendFileSync(logPath, claudePrompt + claudeEnd)
    expect(tracker.poll(logPath)).toBe(1)
    fs.appendFileSync(logPath, claudeDuration)
    expect(tracker.poll(logPath)).toBe(0)
    fs.appendFileSync(logPath, claudePrompt + claudeDuration + claudePrompt + claudeEnd)
    expect(tracker.poll(logPath)).toBe(2)
  })

  test('reports a turn already running when tracking starts', () => {
    const logPath = tempLog()
    const tracker = new TurnCompletionTracker()
    tracker.poll(logPath)
    fs.appendFileSync(logPath, claudeEnd)
    expect(tracker.poll(logPath)).toBe(1)
  })

  test('waits for a partially written line to finish', () => {
    const logPath = tempLog()
    const tracker = new TurnCompletionTracker()
    tracker.poll(logPath)
    fs.appendFileSync(logPath, claudeEnd.slice(0, 10))
    expect(tracker.poll(logPath)).toBe(0)
    fs.appendFileSync(logPath, claudeEnd.slice(10))
    expect(tracker.poll(logPath)).toBe(1)
  })

  test('ignores missing files and forgets untracked logs', () => {
    const tracker = new TurnCompletionTracker()
    expect(tracker.poll('/nonexistent/session.jsonl')).toBe(0)
    expect(tracker.offset('/nonexistent/session.jsonl')).toBeNull()

    const logPath = tempLog()
    tracker.poll(logPath)
    tracker.retain(new Set())
    expect(tracker.offset(logPath)).toBeNull()
  })
})
