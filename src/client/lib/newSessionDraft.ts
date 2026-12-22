/**
 * newSessionDraft.ts - What the new-session page keeps while it is off screen (typed text
 * and picked options, for this page load; the last agent, across loads), and the text a
 * just-opened chat's composer should start with.
 */
import { safeStorage } from '../utils/storage'
import type { OptionDraft } from './newChatFlow'

const LAST_AGENT_KEY = 'agentboard-new-session-agent'

export const newSessionDraft: { text: string; optionsByAgent: Record<string, OptionDraft> } = {
  text: '',
  optionsByAgent: {},
}

export function readLastAgent(): string | null {
  const value = safeStorage.getItem(LAST_AGENT_KEY)
  return typeof value === 'string' && value ? value : null
}

export function saveLastAgent(agentId: string): void {
  try {
    void safeStorage.setItem(LAST_AGENT_KEY, agentId)
  } catch {
    // Without storage the page just starts on the first agent.
  }
}

const composerSeeds = new Map<string, string>()

export function seedComposer(chatId: string, text: string): void {
  composerSeeds.set(chatId, text)
}

export function getComposerSeed(chatId: string): string | undefined {
  return composerSeeds.get(chatId)
}

export function clearComposerSeed(chatId: string): void {
  composerSeeds.delete(chatId)
}
