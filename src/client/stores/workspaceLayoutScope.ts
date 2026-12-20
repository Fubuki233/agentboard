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
  bottomTerminalIds: string[]
  activeBottomTerminalId: string | null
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
    const panes = capTerminalPanes(parsed.panes.filter((id): id is string => typeof id === 'string'))
    const paneSet = new Set(panes)
    const rawBottom = Array.isArray(parsed.bottomTerminalIds)
      ? parsed.bottomTerminalIds.filter((id): id is string => typeof id === 'string' && !paneSet.has(id))
      : []
    const bottomTerminalIds = Array.from(new Set(rawBottom))
    const activeBottomTerminalId =
      typeof parsed.activeBottomTerminalId === 'string' && bottomTerminalIds.includes(parsed.activeBottomTerminalId)
        ? parsed.activeBottomTerminalId
        : bottomTerminalIds[bottomTerminalIds.length - 1] ?? null
    return {
      panes,
      dockLayout: parsed.dockLayout ?? null,
      bottomTerminalIds,
      activeBottomTerminalId,
    }
  } catch {
    return null
  }
}

function writeLayout(key: string, { panes, dockLayout, bottomTerminalIds, activeBottomTerminalId }: SavedLayout): void {
  try {
    const payload =
      bottomTerminalIds.length > 0
        ? { panes, dockLayout, bottomTerminalIds, activeBottomTerminalId }
        : { panes, dockLayout }
    void safeStorage.setItem(key, JSON.stringify(payload))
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
  else if (!isFirst) {
    useWorkspaceStore.setState({
      panes: [],
      dockLayout: null,
      bottomTerminalIds: [],
      activeBottomTerminalId: null,
    })
  }
  writeLayout(key, useWorkspaceStore.getState())
  unsubscribe ??= useWorkspaceStore.subscribe((state, previous) => {
    if (
      !activeKey ||
      (state.panes === previous.panes &&
        state.dockLayout === previous.dockLayout &&
        state.bottomTerminalIds === previous.bottomTerminalIds &&
        state.activeBottomTerminalId === previous.activeBottomTerminalId)
    ) {
      return
    }
    writeLayout(activeKey, state)
  })
}

export function resetWorkspaceLayoutScopeForTests(): void {
  unsubscribe?.()
  unsubscribe = null
  activeKey = null
}
