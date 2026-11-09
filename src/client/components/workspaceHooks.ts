/**
 * workspaceHooks.ts - Shared session permission checks for workspace tabs.
 */
import type { Session } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'

/** Remote sessions can only be managed when the server allows it. */
export function useRemoteControl(session: Session | undefined): boolean {
  const remoteAllowControl = useSessionStore((state) => state.remoteAllowControl)
  if (!session) return false
  return !session.remote || (remoteAllowControl && session.source === 'managed')
}
