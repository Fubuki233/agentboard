import { describe, expect, test } from 'bun:test'
import { resolveAgentSessionDisplayName, isAutomaticCodexDisplayName } from '../agentSessions'
import type { AgentSessionRecord } from '../db'

describe('resolveAgentSessionDisplayName with Claude titles', () => {
  const baseRecord = (overrides?: Partial<AgentSessionRecord>): AgentSessionRecord => ({
    id: 1,
    sessionId: 'claude-session-abc',
    logFilePath: '/tmp/test.jsonl',
    agentType: 'claude',
    displayName: '',
    projectPath: '/workspace/myproject',
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    ...overrides,
  } as AgentSessionRecord)

  describe('for claude and claude-rp with automatic display names', () => {
    test('returns agentName when available', () => {
      const record = baseRecord({ agentType: 'claude' })
      const resolveClaudeTitle = () => ({
        agentName: 'My Agent',
        aiTitle: 'My Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('My Agent')
    })

    test('falls back to aiTitle when agentName is null', () => {
      const record = baseRecord({ agentType: 'claude' })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: 'Generated Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Generated Title')
    })

    test('falls back to displayName when both titles are null', () => {
      const record = baseRecord({ agentType: 'claude', displayName: 'fallback' })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('fallback')
    })

    test('handles empty displayName (automatic)', () => {
      const record = baseRecord({ agentType: 'claude', displayName: '' })
      const resolveClaudeTitle = () => ({
        agentName: 'Agent Name',
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Agent Name')
    })

    test('handles numeric displayName (automatic)', () => {
      const record = baseRecord({ agentType: 'claude', displayName: '12345' })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: 'Auto Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Auto Title')
    })

    test('handles session-id prefix displayName (automatic)', () => {
      const record = baseRecord({
        agentType: 'claude',
        sessionId: 'claude-abc123',
        displayName: 'claude-a',
        logFilePath: '/tmp/test.jsonl',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Custom Name',
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Custom Name')
    })

    test('handles project leaf displayName (automatic)', () => {
      const record = baseRecord({
        agentType: 'claude',
        projectPath: '/workspace/myproject',
        displayName: 'myproject',
      })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: 'Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Title')
    })

    test('handles generated two-word displayName (automatic)', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: 'blue-light',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Agent',
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Agent')
    })
  })

  describe('for claude-rp with automatic display names', () => {
    test('uses titles with claude-rp agentType', () => {
      const record = baseRecord({
        agentType: 'claude-rp',
        displayName: '',
      })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: 'RP Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('RP Title')
    })
  })

  describe('non-automatic displayNames (unchanged even with titles)', () => {
    test('returns displayName when non-automatic', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: 'User Set Name',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Should Be Ignored',
        aiTitle: 'Also Ignored',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('User Set Name')
    })

    test('handles CJK non-automatic displayName', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '我的项目',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Chinese Name',
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('我的项目')
    })

    test('ignores titles when displayName looks non-automatic', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: 'custom-project-name',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Agent',
        aiTitle: 'Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('custom-project-name')
    })
  })

  describe('for non-claude agentTypes (Codex behavior unchanged)', () => {
    test('ignores resolveClaudeTitle for codex', () => {
      const record = baseRecord({
        agentType: 'codex',
        displayName: '',
      })
      const resolveCodexTitle = () => ({ name: 'Codex Name', title: 'Codex Title' })
      const resolveClaudeTitle = () => ({
        agentName: 'Should Be Ignored',
        aiTitle: 'Also Ignored',
      })

      const result = resolveAgentSessionDisplayName(
        record,
        resolveCodexTitle,
        resolveClaudeTitle
      )
      // Codex behavior uses its own title resolver
      expect(result).not.toBe('Should Be Ignored')
    })

    test('returns trimmed displayName for non-claude non-codex agentTypes', () => {
      const record = baseRecord({
        agentType: 'pi',
        displayName: '  User Display  ',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Should Be Ignored',
        aiTitle: 'Also Ignored',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('User Display')
    })
  })

  describe('resolveClaudeTitle returning null', () => {
    test('handles resolveClaudeTitle returning null for missing file', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '',
      })
      const resolveClaudeTitle = () => null

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      // Should fall back to displayName (empty, trimmed)
      expect(result).toBe('')
    })

    test('falls back to displayName when resolver returns null', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: 'fallback name',
      })
      const resolveClaudeTitle = () => null

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('fallback name')
    })
  })

  describe('priority: agentName > aiTitle > displayName', () => {
    test('agentName takes priority over aiTitle', () => {
      const record = baseRecord({ agentType: 'claude', displayName: '' })
      const resolveClaudeTitle = () => ({
        agentName: 'Agent Priority',
        aiTitle: 'AI Title',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Agent Priority')
    })

    test('aiTitle takes priority over displayName', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '',
        logFilePath: '/tmp/test.jsonl',
      })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: 'AI Priority',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('AI Priority')
    })

    test('displayName used when both titles are null', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: 'final fallback',
      })
      const resolveClaudeTitle = () => ({
        agentName: null,
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('final fallback')
    })
  })

  describe('undefined resolveClaudeTitle parameter', () => {
    test('handles undefined resolveClaudeTitle (optional parameter)', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '',
      })

      const result = resolveAgentSessionDisplayName(record, undefined, undefined)
      // Should return trimmed displayName since resolver not provided
      expect(result).toBe('')
    })

    test('uses provided resolver when available', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '',
        logFilePath: '/tmp/test.jsonl',
      })
      const resolveClaudeTitle = () => ({
        agentName: 'Provided Resolver',
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Provided Resolver')
    })
  })

  describe('whitespace handling', () => {
    test('trims displayName', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '   Name   ',
      })
      const resolveClaudeTitle = undefined

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Name')
    })

    test('uses resolver result as-is (resolver returns normalized titles)', () => {
      const record = baseRecord({
        agentType: 'claude',
        displayName: '',
        logFilePath: '/tmp/test.jsonl',
      })
      // Resolver (ClaudeSessionTitleStore) normalizes titles before returning
      const resolveClaudeTitle = () => ({
        agentName: 'Already Normalized',
        aiTitle: null,
      })

      const result = resolveAgentSessionDisplayName(record, undefined, resolveClaudeTitle)
      expect(result).toBe('Already Normalized')
    })
  })
})
