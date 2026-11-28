/**
 * workspaceLayoutScope.ts - Keeps a separate terminal layout for each identity
 * (system user + workspace slot). The server only sends a tab the sessions of
 * its own slot, so a single shared layout lost every other identity's tabs as
 * soon as the session list arrived. Each identity's panes and Dockview layout
 * live under their own storage key; the first identity entered after a load
 * adopts whatever the store already holds, which migrates the old shared layout.
 */
import { safeStorage } from '../utils/storage'
import { useWorkspaceStore } from './workspaceStore'
import { capTerminalPanes } from '../lib/filePanels'

export const LAYOUT_KEY_PREFIX = 'agentboard-workspace-layout:'

interface SavedLayout {
  panes: string[]
  dockLayout: unknown
}

export function workspaceLayoutKey(systemUser: string, slotId: string): string {
  return `${LAYOUT_KEY_PREFIX}${encodeURIComponent(systemUser)}:${encodeURIComponent(slotId)}`
}

function readLayout(key: string): SavedLayout | null {
  try {
    const raw = safeStorage.getItem(key)
    if (typeof raw !== 'string') return null
    const parsed = JSON.parse(raw) as Partial<SavedLayout> | null
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.panes)) return null
    return {
      panes: capTerminalPanes(parsed.panes.filter((id): id is string => typeof id === 'string')),
      dockLayout: parsed.dockLayout ?? null,
    }
  } catch {
    return null
  }
}

function writeLayout(key: string, { panes, dockLayout }: SavedLayout): void {
  try {
    void safeStorage.setItem(key, JSON.stringify({ panes, dockLayout }))
  } catch {
    // A full or unavailable storage only costs the saved layout.
  }
}

let activeKey: string | null = null
let unsubscribe: (() => void) | null = null

/** Shows the layout saved for this identity. Call before the workspace mounts. */
export function enterWorkspaceLayout(systemUser: string, slotId: string): void {
  const key = workspaceLayoutKey(systemUser, slotId)
  if (key === activeKey) return
  const isFirst = activeKey === null
  activeKey = key
  const saved = readLayout(key)
  if (saved) useWorkspaceStore.setState(saved)
  else if (!isFirst) useWorkspaceStore.setState({ panes: [], dockLayout: null })
  writeLayout(key, useWorkspaceStore.getState())
  unsubscribe ??= useWorkspaceStore.subscribe((state, previous) => {
    if (!activeKey || (state.panes === previous.panes && state.dockLayout === previous.dockLayout)) return
    writeLayout(activeKey, state)
  })
}

export function resetWorkspaceLayoutScopeForTests(): void {
  unsubscribe?.()
  unsubscribe = null
  activeKey = null
}
