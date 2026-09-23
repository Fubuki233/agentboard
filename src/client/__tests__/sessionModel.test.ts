import { describe, expect, test } from 'bun:test'
import {
  getAgentLabel,
  getCommandModel,
  getCommandReasoningEffort,
} from '../utils/sessionModel'

describe('session model label', () => {
  test('extracts long and short model flags', () => {
    expect(getCommandModel('claude --model opus')).toBe('opus')
    expect(getCommandModel('codex --model=gpt-5.6')).toBe('gpt-5.6')
    expect(getCommandModel("bash -lc 'codex -m o3'" )).toBe('o3')
  })

  test('supports quoted model names and unknown defaults', () => {
    expect(getCommandModel('claude --model "claude sonnet"')).toBe('claude sonnet')
    expect(getCommandModel('claude')).toBeNull()
    expect(getAgentLabel('claude-rp')).toBe('Claude RP')
    expect(getAgentLabel(undefined)).toBe('Agent')
  })

  test('extracts Codex reasoning effort from config and direct flags', () => {
    expect(getCommandReasoningEffort(
      'codex -c model_reasoning_effort="xhigh"'
    )).toBe('xhigh')
    expect(getCommandReasoningEffort(
      "codex --config='model_reasoning_effort=high'"
    )).toBe('high')
    expect(getCommandReasoningEffort(
      'codex --reasoning-effort=medium'
    )).toBe('medium')
    expect(getCommandReasoningEffort('codex')).toBeNull()
  })
})
