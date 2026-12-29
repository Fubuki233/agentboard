/**
 * StatusBar.tsx - The thin bar along the bottom of the desktop layout: machine
 * load on the left, the next session waiting for the user on the right.
 */
import { useMemo } from 'react'
import { ChevronRightIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { useBoardSummary } from '../hooks/useBoardSummary'
import { availableMetrics, defaultMetrics, readMetric } from '../lib/hostMetricKeys'
import { hostIdForSession, visibleHostIds } from '../lib/monitorHosts'
import { meterTone } from '../lib/systemMetrics'
import { useHostMetricsStore } from '../stores/hostMetricsStore'
import { useMonitorPrefsStore } from '../stores/monitorPrefsStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'
import MetricIcon from './monitor/MetricIcon'
import { ICON_TONE, STATUS_DOT, VALUE_TONE } from './monitor/monitorStyles'

const itemClass = 'flex h-full items-center px-[8px] text-[12px] text-secondary transition-colors hover:bg-hover hover:text-primary'

function HostItem({ hostId }: { hostId: string }) {
  const { t } = useAppTranslation()
  const host = useHostMetricsStore((state) => state.hosts.find((candidate) => candidate.id === hostId))
  const metrics = useHostMetricsStore((state) => state.metrics[hostId] ?? null)
  const chosen = useMonitorPrefsStore((state) => state.metricsByHost[hostId])
  const gpuMode = useMonitorPrefsStore((state) => state.gpuMode)
  const showChart = useMonitorPrefsStore((state) => state.showChart)
  const showSidebarView = useWorkspaceStore((state) => state.showSidebarView)
  const available = availableMetrics(metrics)
  const keys = (chosen ?? defaultMetrics()).filter((key) => available.includes(key))

  return (
    <button
      type="button"
      data-testid={`status-host-${hostId}`}
      title={host?.error}
      onClick={() => {
        showChart(hostId)
        showSidebarView('monitor')
      }}
      className={`${itemClass} shrink-0 gap-[10px]`}
    >
      <span className="flex items-center gap-[6px]">
        <span className={`size-[6px] shrink-0 rounded-full ${STATUS_DOT[host?.status ?? 'ok']}`} />
        <span className="max-w-[10em] truncate">{host?.name ?? hostId}</span>
      </span>
      {host?.status === 'error' ? (
        <span className="text-danger">{t('workspace.monitor.status.error')}</span>
      ) : (
        keys.map((key) => {
          const { percent, label } = readMetric(metrics, key, gpuMode)
          const tone = meterTone(percent)
          return (
            <span key={key} title={t(`workspace.monitor.metric.${key}`)} className="flex items-center gap-[4px]" data-testid={`status-metric-${key}`}>
              <MetricIcon metricKey={key} size={13} className={ICON_TONE[tone]} />
              <span className={`min-w-[2.3em] tabular-nums ${VALUE_TONE[tone]}`}>{label}</span>
            </span>
          )
        })
      )}
    </button>
  )
}

interface StatusBarProps {
  sessions: Session[]
  selectedSessionId: string | null
  onOpenSession: (sessionId: string) => void
  onOpenChat: (chatId: string) => void
}

export default function StatusBar({ sessions, selectedSessionId, onOpenSession, onOpenChat }: StatusBarProps) {
  const { t } = useAppTranslation()
  const { nextTarget } = useBoardSummary(sessions, selectedSessionId)
  const hosts = useHostMetricsStore((state) => state.hosts)
  const pinnedHostIds = useMonitorPrefsStore((state) => state.pinnedHostIds)
  const pinsCustomized = useMonitorPrefsStore((state) => state.pinsCustomized)
  const followTerminalHost = useMonitorPrefsStore((state) => state.followTerminalHost)
  const selected = sessions.find((session) => session.id === selectedSessionId) ?? null
  const terminalHostId = hostIdForSession(selected, hosts)
  const hostIds = useMemo(
    // Nothing to show until the server has sent its machines.
    () => (hosts.length > 0 ? visibleHostIds({ hosts, pinnedHostIds, pinsCustomized, followTerminalHost, terminalHostId }) : []),
    [hosts, pinnedHostIds, pinsCustomized, followTerminalHost, terminalHostId]
  )

  return (
    <footer data-testid="status-bar" className="flex h-[24px] shrink-0 items-center border-t border-border bg-sidebar px-[4px]">
      <div className="flex h-full min-w-0 shrink overflow-hidden">
        {hostIds.map((id) => <HostItem key={id} hostId={id} />)}
      </div>
      <span className="flex-1" />
      {nextTarget && (
        <button
          type="button"
          data-testid="status-next-attention"
          onClick={() => (nextTarget.kind === 'session' ? onOpenSession : onOpenChat)(nextTarget.id)}
          className={`${itemClass} min-w-0 max-w-[50%] gap-[6px]`}
        >
          <StatusGlyph column="attention" className="!h-[14px] !w-[14px]" />
          <span className="truncate">{t('workspace.nextAttention', { name: nextTarget.name })}</span>
          <ChevronRightIcon width={12} height={12} className="shrink-0" />
        </button>
      )}
    </footer>
  )
}
