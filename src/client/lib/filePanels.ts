/**
 * filePanels.ts - Ids and bookkeeping for file preview tabs that share the
 * workspace with terminal tabs. Session ids can contain ":" and paths almost
 * anything, so the pair is JSON-encoded after a fixed prefix.
 */
// Terminal tabs each hold a live connection, so they are capped.
export const MAX_PANES = 9

const FILE_PANEL_PREFIX = 'file:'
const PREVIEW_PANEL_PREFIX = 'preview:'
const CHAT_PANEL_PREFIX = 'chat:'

/** The docked file explorer: one panel that can sit at either edge or among the tabs. */
export const EXPLORER_PANEL_ID = 'explorer'
/** The docked ports panel: lists forwarded and auto-detected local ports. */
export const PORTS_PANEL_ID = 'ports'
/** The new-session page: one tab that turns into the chat or terminal started from it. */
export const NEW_SESSION_PANEL_ID = 'new-session'

export function previewPanelId(port: number): string {
  return `${PREVIEW_PANEL_PREFIX}${port}`
}

export function parsePreviewPanelId(id: string): number | null {
  if (!id.startsWith(PREVIEW_PANEL_PREFIX)) return null
  const raw = id.slice(PREVIEW_PANEL_PREFIX.length)
  if (!/^\d{1,5}$/.test(raw)) return null
  const port = Number(raw)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

export function isPreviewPanelId(id: string): boolean {
  return parsePreviewPanelId(id) !== null
}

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

export function chatPanelId(chatId: string): string {
  return `${CHAT_PANEL_PREFIX}${chatId}`
}

export function parseChatPanelId(id: string): string | null {
  if (!id.startsWith(CHAT_PANEL_PREFIX)) return null
  const chatId = id.slice(CHAT_PANEL_PREFIX.length)
  return chatId.length > 0 ? chatId : null
}

export function isChatPanelId(id: string): boolean {
  return parseChatPanelId(id) !== null
}

export function isFilePanelId(id: string): boolean {
  return parseFilePanelId(id) !== null
}

/** Panels that are not terminal sessions: file, preview, chat and new-session tabs, explorer and ports. */
export function isToolPanelId(id: string): boolean {
  return (
    id === EXPLORER_PANEL_ID ||
    id === PORTS_PANEL_ID ||
    id === NEW_SESSION_PANEL_ID ||
    isFilePanelId(id) ||
    isPreviewPanelId(id) ||
    isChatPanelId(id)
  )
}

/** Edge tool panels that should not receive new terminal/file/preview content tabs. */
export function isSidebarToolPanelId(id: string): boolean {
  return id === EXPLORER_PANEL_ID || id === PORTS_PANEL_ID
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
    if (
      id === EXPLORER_PANEL_ID ||
      id === PORTS_PANEL_ID ||
      id === NEW_SESSION_PANEL_ID ||
      isPreviewPanelId(id) ||
      isChatPanelId(id)
    ) {
      return true
    }
    const file = parseFilePanelId(id)
    if (file) return isChatPanelId(file.sessionId) || validIds.has(file.sessionId)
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
  const sidebarOnly = (group: GroupSummary) =>
    group.panelIds.length > 0 && group.panelIds.every((id) => isSidebarToolPanelId(id))
  const active = groups.find((group) => group.id === activeGroupId)
  if (active && !sidebarOnly(active)) return active.id
  return groups.find((group) => !sidebarOnly(group))?.id ?? null
}
