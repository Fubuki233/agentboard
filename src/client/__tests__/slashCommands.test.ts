import { describe, expect, test } from 'bun:test'
import { getSlashCommandSuggestions } from '../utils/slashCommands'

describe('slash command suggestions', () => {
  test('filters commands for the active agent and localizes descriptions', () => {
    expect(getSlashCommandSuggestions('/mo', 'codex', 'zh-CN')).toEqual([
      {
        command: '/model',
        description: '选择模型和推理强度',
        argumentHint: undefined,
      },
    ])
    expect(
      getSlashCommandSuggestions('/doctor', 'claude', 'en')
        .map((suggestion) => suggestion.command)
    ).toEqual(['/doctor'])
    expect(getSlashCommandSuggestions('/doctor', 'codex', 'en')).toEqual([])
  })

  test('only opens while completing the first slash command token', () => {
    expect(getSlashCommandSuggestions('hello /mo', 'codex', 'en')).toEqual([])
    expect(getSlashCommandSuggestions('/model ', 'codex', 'en')).toEqual([])
    expect(getSlashCommandSuggestions('   /st', 'codex', 'en')[0]?.command).toBe('/status')
  })
})
