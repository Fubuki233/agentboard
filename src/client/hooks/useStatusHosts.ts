/**
 * useStatusHosts.ts - The machines the status bar shows, in order.
 */
import { useMemo } from 'react'
import type { Session } from '@shared/types'
import { hostIdForSession, visibleHostIds } from '../lib/monitorHosts'
import { useHostMetricsStore } from '../stores/hostMetricsStore'
import { useMonitorPrefsStore } from '../stores/monitorPrefsStore'

export function useStatusHosts(selectedSession: Session | null): string[] {
  const hosts = useHostMetricsStore((state) => state.hosts)
  const pinnedHostIds = useMonitorPrefsStore((state) => state.pinnedHostIds)
  const pinsCustomized = useMonitorPrefsStore((state) => state.pinsCustomized)
  const followTerminalHost = useMonitorPrefsStore((state) => state.followTerminalHost)
  const terminalHostId = hostIdForSession(selectedSession, hosts)
  return useMemo(
    // Nothing to show until the server has sent its machines.
    () => (hosts.length > 0 ? visibleHostIds({ hosts, pinnedHostIds, pinsCustomized, followTerminalHost, terminalHostId }) : []),
    [hosts, pinnedHostIds, pinsCustomized, followTerminalHost, terminalHostId]
  )
}
