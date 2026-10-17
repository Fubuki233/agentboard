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
