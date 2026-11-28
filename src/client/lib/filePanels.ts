/**
 * filePanels.ts - Ids and bookkeeping for file preview tabs that share the
 * workspace with terminal tabs. Session ids can contain ":" and paths almost
 * anything, so the pair is JSON-encoded after a fixed prefix.
 */
// Terminal tabs each hold a live connection, so they are capped.
export const MAX_PANES = 9

const FILE_PANEL_PREFIX = 'file:'

/** The docked file explorer: one panel that can sit at either edge or among the tabs. */
export const EXPLORER_PANEL_ID = 'explorer'

export function filePanelId(sessionId: string, path: string): string {
  return `${FILE_PANEL_PREFIX}${JSON.stringify([sessionId, path])}`
}

export function parseFilePanelId(id: string): { sessionId: string; path: string } | null {
  if (!id.startsWith(FILE_PANEL_PREFIX)) return null
  try {
    const value: unknown = JSON.parse(id.slice(FILE_PANEL_PREFIX.length))
    if (!Array.isArray(value) || value.length !== 2) return null
    const [sessionId, path] = value
    return typeof sessionId === 'string' && typeof path === 'string' ? { sessionId, path } : null
  } catch {
    return null
  }
}

export function isFilePanelId(id: string): boolean {
  return parseFilePanelId(id) !== null
}

/** Panels that are not sessions: file tabs and the explorer. */
export function isToolPanelId(id: string): boolean {
  return id === EXPLORER_PANEL_ID || isFilePanelId(id)
}

/** Terminals are capped at MAX_PANES; file tabs and the explorer are not counted. */
export function terminalPaneCount(ids: readonly string[]): number {
  return ids.filter((id) => !isToolPanelId(id)).length
}

/**
 * Keeps panes whose session still exists: a terminal pane by its own id, a file
 * tab by the session it reads through. Terminal panes beyond the cap are dropped.
 */
export function keepPanes(ids: readonly string[], validIds: ReadonlySet<string>): string[] {
  let terminals = 0
  return ids.filter((id) => {
    if (id === EXPLORER_PANEL_ID) return true
    const file = parseFilePanelId(id)
    if (file) return validIds.has(file.sessionId)
    if (!validIds.has(id) || terminals >= MAX_PANES) return false
    terminals += 1
    return true
  })
}

/** Like keepPanes for a saved layout, before sessions are known. */
export function capTerminalPanes(ids: readonly string[]): string[] {
  let terminals = 0
  return ids.filter((id) => {
    if (isToolPanelId(id)) return true
    terminals += 1
    return terminals <= MAX_PANES
  })
}

export interface GroupPanel {
  id: string
  preview: boolean
}

/**
 * Where a requested file goes: an open tab for it is reused anywhere in the
 * workspace; otherwise it opens in the active group, replacing that group's
 * unpinned file preview tab, as VS Code does with preview editors.
 */
export function planFileOpen(
  allPanelIds: readonly string[],
  activeGroupPanels: readonly GroupPanel[],
  id: string
): { focus: string } | { add: string; replace: string | null } {
  if (allPanelIds.includes(id)) return { focus: id }
  const preview = activeGroupPanels.find((panel) => panel.preview && isFilePanelId(panel.id))
  return { add: id, replace: preview?.id ?? null }
}

export interface GroupSummary {
  id: string
  panelIds: readonly string[]
}

/**
 * The group a terminal or file should open in: the active one, unless it holds
 * only the explorer, in which case the first group with other content. Null means
 * every group is explorer-only (or there are none); open beside the explorer then.
 */
export function pickContentGroup(groups: readonly GroupSummary[], activeGroupId: string | null): string | null {
  const explorerOnly = (group: GroupSummary) =>
    group.panelIds.length > 0 && group.panelIds.every((id) => id === EXPLORER_PANEL_ID)
  const active = groups.find((group) => group.id === activeGroupId)
  if (active && !explorerOnly(active)) return active.id
  return groups.find((group) => !explorerOnly(group))?.id ?? null
}
