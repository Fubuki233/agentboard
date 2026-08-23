import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  clearSessionModelCache,
  extractSessionModel,
} from '../sessionModel'

const tempPaths: string[] = []

function writeLog(lines: unknown[]): string {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-model-'))
  const logPath = path.join(tempDir, 'session.jsonl')
  fs.writeFileSync(logPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  tempPaths.push(tempDir)
  return logPath
}

afterEach(() => {
  clearSessionModelCache()
  for (const tempPath of tempPaths.splice(0)) {
    fs.rmSync(tempPath, { recursive: true, force: true })
  }
})

describe('extractSessionModel', () => {
  test('reads the latest Codex model from structured turn metadata', () => {
    const logPath = writeLog([
      { type: 'turn_context', payload: { model: 'gpt-5.4' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'use gpt-fake' } },
      { type: 'turn_context', payload: { model: 'gpt-5.6-codex' } },
    ])

    expect(extractSessionModel(logPath, 'codex')).toBe('gpt-5.6-codex')
  })

  test('scans past a multi-megabyte tool record instead of relying on a fixed tail', () => {
    const logPath = writeLog([
      { type: 'turn_context', payload: { model: 'gpt-5.6-sol' } },
      { type: 'response_item', payload: { output: 'x'.repeat(2 * 1024 * 1024) } },
    ])

    expect(extractSessionModel(logPath, 'codex')).toBe('gpt-5.6-sol')
  })

  test('reads Claude model metadata and ignores model names in user content', () => {
    const logPath = writeLog([
      { type: 'assistant', message: { model: 'claude-opus-4-1', content: [] } },
      { type: 'user', message: { content: 'switch to definitely-not-a-model' } },
    ])

    expect(extractSessionModel(logPath, 'claude')).toBe('claude-opus-4-1')
  })

  test('refreshes the cached model when the active log grows', () => {
    const logPath = writeLog([
      { type: 'model_change', modelId: 'model-one' },
    ])
    expect(extractSessionModel(logPath, 'pi')).toBe('model-one')

    fs.appendFileSync(logPath, `${JSON.stringify({ type: 'model_change', modelId: 'model-two' })}\n`)

    expect(extractSessionModel(logPath, 'pi')).toBe('model-two')
  })

  test('returns null for missing and untrusted logs', () => {
    const logPath = writeLog([
      { type: 'user', model: 'injected-model', message: { model: 'also-injected' } },
    ])

    expect(extractSessionModel(logPath, 'codex')).toBeNull()
    expect(extractSessionModel(`${logPath}.missing`, 'codex')).toBeNull()
  })
})
