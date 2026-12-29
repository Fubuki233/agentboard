/**
 * HostLoadButton.tsx - One machine's name and chosen readings on a single line, as in the
 * status bar and at the bottom of the phone's session panel. It opens the machine's charts.
 */
import { availableMetrics, defaultMetrics, readMetric } from '../../lib/hostMetricKeys'
import { meterTone } from '../../lib/systemMetrics'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import { useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import MetricIcon from './MetricIcon'
import { ICON_TONE, STATUS_DOT, VALUE_TONE } from './monitorStyles'

interface HostLoadButtonProps {
  hostId: string
  className: string
  testId: string
  /** Shows only the first readings the user chose, where there is no room for all. */
  maxMetrics?: number
}

export default function HostLoadButton({ hostId, className, testId, maxMetrics }: HostLoadButtonProps) {
  const { t } = useAppTranslation()
  const host = useHostMetricsStore((state) => state.hosts.find((candidate) => candidate.id === hostId))
  const metrics = useHostMetricsStore((state) => state.metrics[hostId] ?? null)
  const chosen = useMonitorPrefsStore((state) => state.metricsByHost[hostId])
  const gpuMode = useMonitorPrefsStore((state) => state.gpuMode)
  const showChart = useMonitorPrefsStore((state) => state.showChart)
  const showSidebarView = useWorkspaceStore((state) => state.showSidebarView)
  const available = availableMetrics(metrics)
  const keys = (chosen ?? defaultMetrics()).filter((key) => available.includes(key)).slice(0, maxMetrics)

  return (
    <button
      type="button"
      data-testid={testId}
      title={host?.error}
      onClick={() => {
        showChart(hostId)
        showSidebarView('monitor')
      }}
      className={className}
    >
      <span className="flex min-w-0 items-center gap-[6px]">
        <span className={`size-[6px] shrink-0 rounded-full ${STATUS_DOT[host?.status ?? 'ok']}`} />
        <span className="max-w-[10em] truncate">{host?.name ?? hostId}</span>
      </span>
      {host?.status === 'error' ? (
        <span className="shrink-0 text-danger">{t('workspace.monitor.status.error')}</span>
      ) : (
        keys.map((key) => {
          const { percent, label } = readMetric(metrics, key, gpuMode)
          const tone = meterTone(percent)
          return (
            <span key={key} title={t(`workspace.monitor.metric.${key}`)} className="flex shrink-0 items-center gap-[4px]" data-testid={`status-metric-${key}`}>
              <MetricIcon metricKey={key} size={13} className={ICON_TONE[tone]} />
              <span className={`min-w-[2.3em] tabular-nums ${VALUE_TONE[tone]}`}>{label}</span>
            </span>
          )
        })
      )}
    </button>
  )
}
