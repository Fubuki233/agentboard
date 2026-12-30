/**
 * workspaceHooks.ts - What workspace tabs share: permission checks and tab actions.
 */
import type { DockviewApi, DockviewPanelApi } from 'dockview-react'
import type { Session } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'

/** Remote sessions can only be managed when the server allows it. */
export function useRemoteControl(session: Session | undefined): boolean {
  const remoteAllowControl = useSessionStore((state) => state.remoteAllowControl)
  if (!session) return false
  return !session.remote || (remoteAllowControl && session.source === 'managed')
}

interface PanelLike {
  id: string
  params?: Record<string, unknown>
  api: { close: () => void }
}

/** Closes the other tabs of a tab's group; copied first, as closing changes the list. */
export function closeOtherTabs(api: DockviewPanelApi): void {
  const panels = [...api.group.panels]
  for (const panel of panels) {
    if (panel.id !== api.id) panel.api.close()
  }
}

/** Closes every tab to the right of this tab in its group. */
export function closeTabsToRight(api: DockviewPanelApi): void {
  const panels = [...api.group.panels]
  const index = panels.findIndex((panel) => panel.id === api.id)
  if (index < 0) return
  for (const panel of panels.slice(index + 1)) {
    panel.api.close()
  }
}

/** Closes every tab in this tab's group. */
export function closeAllTabs(api: DockviewPanelApi): void {
  const panels = [...api.group.panels]
  for (const panel of panels) {
    panel.api.close()
  }
}

/** Closes tabs in this group that do not have unsaved edits (`dirty !== true`). */
export function closeSavedTabs(
  api: DockviewPanelApi,
  isDirty: (panel: PanelLike) => boolean = (panel) => Boolean(panel.params?.dirty)
): void {
  const panels = [...api.group.panels] as PanelLike[]
  for (const panel of panels) {
    if (!isDirty(panel)) panel.api.close()
  }
}

/** Moves this tab into a newly created split group to the right of its current group. */
export function splitTabRight(api: DockviewPanelApi, containerApi: DockviewApi): void {
  const targetGroup = containerApi.addGroup({
    referenceGroup: api.group,
    direction: 'right',
  })
  api.moveTo({ group: targetGroup })
}
