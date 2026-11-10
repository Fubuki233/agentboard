/**
 * HostMeters.tsx - Top-bar resource monitor: up to three hosts, each a status
 * dot, its name and its chosen metric cells. Clicking a host opens the monitor
 * popover on that host.
 */
import { useMemo, useRef, useState } from 'react'
import type { Session } from '@shared/types'
import { availableMetrics, bucketHistory, defaultMetrics, readMetric } from '../../lib/hostMetricKeys'
import { hostIdForSession, visibleHostIds } from '../../lib/monitorHosts'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import { useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import MetricCell, { HISTOGRAM_BARS } from './MetricCell'
import MonitorPopover from './MonitorPopover'
import { STATUS_DOT } from './monitorStyles'

const SAMPLE_INTERVAL_SEC = 2

interface HostMetersProps {
  sessions: Session[]
  selectedSessionId: string | null
  variant?: 'topbar' | 'strip'
}

function HostGroup({ hostId, current, onOpen }: { hostId: string; current: boolean; onOpen: (rect: DOMRect) => void }) {
  const { t } = useAppTranslation()
  const host = useHostMetricsStore((state) => state.hosts.find((candidate) => candidate.id === hostId))
  const metrics = useHostMetricsStore((state) => state.metrics[hostId] ?? null)
  const history = useHostMetricsStore((state) => state.history[hostId])
  const prefs = useMonitorPrefsStore()
  const ref = useRef<HTMLButtonElement>(null)
  const available = availableMetrics(metrics)
  const keys = (prefs.metricsByHost[hostId] ?? defaultMetrics(metrics)).filter((key) => available.includes(key))
  const windowSamples = prefs.histogramWindowSec / SAMPLE_INTERVAL_SEC
  const status = host?.status ?? 'ok'
  const offline = status === 'error'

  return (
    <button
      ref={ref}
      type="button"
      data-testid={`host-meter-${hostId}`}
      onClick={() => ref.current && onOpen(ref.current.getBoundingClientRect())}
      title={host?.error ?? host?.name}
      className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] hover:bg-hover ${current ? 'border-[color:var(--accent)]/30 bg-hover/60' : 'border-transparent'}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
      <span className="max-w-[9em] truncate text-secondary">{host?.name ?? hostId}</span>
      {offline ? (
        <span className="text-danger">{t('workspace.monitor.status.error')}</span>
      ) : (
        keys.map((key) => {
          const reading = readMetric(metrics, key, prefs.gpuMode)
          return (
            <MetricCell
              key={key}
              metricKey={key}
              name={t(`workspace.monitor.metric.${key}`)}
              percent={reading.percent}
              label={reading.label}
              perGpu={reading.perGpu}
              history={bucketHistory(history?.[key] ?? [], HISTOGRAM_BARS, windowSamples)}
              density={prefs.density}
            />
          )
        })
      )}
    </button>
  )
}

export default function HostMeters({ sessions, selectedSessionId, variant = 'topbar' }: HostMetersProps) {
  const hosts = useHostMetricsStore((state) => state.hosts)
  const { pinnedHostIds, pinsCustomized, followTerminalHost } = useMonitorPrefsStore()
  const [popover, setPopover] = useState<{ hostId: string; anchor: DOMRect } | null>(null)
  const selected = sessions.find((session) => session.id === selectedSessionId) ?? null
  const terminalHostId = hostIdForSession(selected, hosts)
  const ids = useMemo(
    () => visibleHostIds({ hosts, pinnedHostIds, pinsCustomized, followTerminalHost, terminalHostId }),
    [hosts, pinnedHostIds, pinsCustomized, followTerminalHost, terminalHostId]
  )

  return (
    <div
      data-testid="host-meters"
      className={variant === 'strip' ? 'flex min-w-0 items-center gap-1 overflow-hidden' : 'flex shrink-0 items-center gap-1'}
    >
      {ids.map((id, index) => (
        <HostGroup
          key={id}
          hostId={id}
          current={index === 0 && followTerminalHost && ids.length > 1}
          onOpen={(anchor) => setPopover({ hostId: id, anchor })}
        />
      ))}
      {popover && (
        <MonitorPopover
          initialHostId={popover.hostId}
          anchor={popover.anchor}
          onClose={() => setPopover(null)}
        />
      )}
    </div>
  )
}
