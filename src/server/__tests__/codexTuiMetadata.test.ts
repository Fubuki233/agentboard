import { describe, expect, test } from 'bun:test'
import { parseCodexTuiMetadata } from '../codexTuiMetadata'

describe('parseCodexTuiMetadata', () => {
  test('reads model, effort, and fast mode from the native status line', () => {
    expect(parseCodexTuiMetadata(`
› Ask Codex to do anything

  gpt-5.6-sol xhigh fast · 68% left · /workspace
`)).toEqual({
      model: 'gpt-5.6-sol',
      reasoningEffort: 'xhigh',
      serviceTier: 'priority',
    })
  })

  test('marks a status line without fast as the default tier', () => {
    expect(parseCodexTuiMetadata(
      '\u001b[36mgpt-5.4 high · ~/project\u001b[0m'
    )).toEqual({
      model: 'gpt-5.4',
      reasoningEffort: 'high',
      serviceTier: 'default',
    })
  })

  test('keeps the max reasoning effort reported by newer Codex builds', () => {
    expect(parseCodexTuiMetadata('gpt-5.6-terra max · ~/project')).toMatchObject({
      model: 'gpt-5.6-terra',
      reasoningEffort: 'max',
    })
  })

  test('ignores model names in regular conversation output', () => {
    expect(parseCodexTuiMetadata(
      'The model gpt-5.6-sol can use xhigh reasoning.'
    )).toBeNull()
  })
})
