/**
 * workspaceHooks.ts - What workspace tabs share: permission checks and tab actions.
 */
import type { DockviewPanelApi } from 'dockview-react'
import type { Session } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'

/** Remote sessions can only be managed when the server allows it. */
export function useRemoteControl(session: Session | undefined): boolean {
  const remoteAllowControl = useSessionStore((state) => state.remoteAllowControl)
  if (!session) return false
  return !session.remote || (remoteAllowControl && session.source === 'managed')
}

/** Closes the other tabs of a tab's group; copied first, as closing changes the list. */
export function closeOtherTabs(api: DockviewPanelApi): void {
  for (const panel of [...api.group.panels]) if (panel.id !== api.id) panel.api.close()
}
