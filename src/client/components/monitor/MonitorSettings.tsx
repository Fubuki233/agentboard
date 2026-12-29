/**
 * MonitorSettings.tsx - What the status bar shows: which machines, up to four
 * ordered metrics for each, and how several GPUs become one number.
 */
import { useState } from 'react'
import { ArrowDownIcon, ArrowUpIcon } from '@untitledui-icons/react/line'
import {
  GPU_METRIC_KEYS,
  SYSTEM_METRIC_KEYS,
  availableMetrics,
  defaultMetrics,
  type MetricKey,
} from '../../lib/hostMetricKeys'
import { LOCAL_HOST_ID, useHostMetricsStore } from '../../stores/hostMetricsStore'
import { MAX_METRICS_PER_HOST, MAX_PINNED_HOSTS, useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { Switch } from '../Switch'
import MetricIcon from './MetricIcon'

function Segmented<T extends string | number>({ value, options, onChange }: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
}) {
  return (
    <div className="flex self-start overflow-hidden rounded-[6px] border border-border">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          onClick={() => onChange(option.value)}
          className={`px-[14px] py-[10px] text-[13px] md:px-[10px] md:py-[4px] md:text-[11px] ${option.value === value ? 'bg-hover text-primary' : 'text-secondary hover:text-primary'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

const orderButtonClass = 'flex size-[36px] items-center justify-center text-muted hover:text-primary disabled:opacity-30 md:size-auto'

export default function MonitorSettings() {
  const { t } = useAppTranslation()
  const [hostId, setHostId] = useState(LOCAL_HOST_ID)
  const hosts = useHostMetricsStore((state) => state.hosts)
  const metrics = useHostMetricsStore((state) => state.metrics[hostId] ?? null)
  const prefs = useMonitorPrefsStore()
  const fallback = defaultMetrics()
  const chosen = prefs.metricsByHost[hostId] ?? fallback
  const available = availableMetrics(metrics)
  const host = hosts.find((candidate) => candidate.id === hostId)
  const autoPins = hosts.filter((candidate) => candidate.id !== LOCAL_HOST_ID).map((candidate) => candidate.id)
  const isPinned = prefs.pinsCustomized ? prefs.pinnedHostIds.includes(hostId) : autoPins.slice(0, MAX_PINNED_HOSTS).includes(hostId)
  /** The first manual toggle starts from what the status bar shows automatically. */
  const pinHost = () => {
    if (!prefs.pinsCustomized) prefs.set({ pinnedHostIds: autoPins.slice(0, MAX_PINNED_HOSTS), pinsCustomized: true })
    useMonitorPrefsStore.getState().togglePin(hostId)
  }

  const row = (key: MetricKey) => {
    const on = chosen.includes(key)
    const index = chosen.indexOf(key)
    const disabled = !available.includes(key) || (!on && chosen.length >= MAX_METRICS_PER_HOST)
    return (
      <div key={key} className={`flex min-h-[44px] items-center gap-[8px] rounded-[4px] px-[4px] text-[14px] md:min-h-0 md:py-[4px] md:text-[12px] ${disabled && !on ? 'opacity-40' : ''}`} data-testid={`monitor-metric-${key}`}>
        <MetricIcon metricKey={key} size={14} className="text-secondary" />
        <span className="flex-1 text-primary">{t(`workspace.monitor.metric.${key}`)}</span>
        {on && (
          <>
            <button type="button" className={orderButtonClass} disabled={index === 0} onClick={() => prefs.moveMetric(hostId, index, index - 1)} aria-label="up">
              <ArrowUpIcon className="size-[16px] md:size-[12px]" />
            </button>
            <button type="button" className={orderButtonClass} disabled={index === chosen.length - 1} onClick={() => prefs.moveMetric(hostId, index, index + 1)} aria-label="down">
              <ArrowDownIcon className="size-[16px] md:size-[12px]" />
            </button>
          </>
        )}
        <Switch checked={on} disabled={disabled && !on} ariaLabel={t(`workspace.monitor.metric.${key}`)} className="md:scale-75" onCheckedChange={() => prefs.toggleMetric(hostId, key, fallback)} />
      </div>
    )
  }

  return (
    <div className="space-y-[12px] text-[14px] md:text-[12px]">
      <div className="flex flex-wrap gap-[6px]">
        {hosts.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            onClick={() => setHostId(candidate.id)}
            className={`h-[36px] rounded-[6px] border px-[12px] text-[13px] md:h-auto md:px-[8px] md:py-[2px] md:text-[11px] ${candidate.id === hostId ? 'border-[color:var(--accent)] bg-hover text-primary' : 'border-border text-secondary'}`}
          >
            {candidate.name}
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <span className="font-medium text-primary">{t('workspace.monitor.metricsFor', { name: host?.name ?? hostId })}</span>
        <span className="text-muted">{t('workspace.monitor.metricLimit', { count: chosen.length, max: MAX_METRICS_PER_HOST })}</span>
      </div>
      {hostId !== LOCAL_HOST_ID && (
        <div className="flex min-h-[44px] items-center justify-between rounded-[4px] px-[4px] md:min-h-0">
          <span className="text-secondary">{t('workspace.monitor.pin')}</span>
          <Switch checked={isPinned} ariaLabel={t('workspace.monitor.pin')} className="md:scale-75" onCheckedChange={() => pinHost()} />
        </div>
      )}
      <div>
        <div className="px-[4px] pb-[4px] text-[12px] text-muted md:text-[10.5px]">{t('workspace.monitor.groupSystem')}</div>
        {SYSTEM_METRIC_KEYS.map(row)}
      </div>
      <div>
        <div className="px-[4px] pb-[4px] text-[12px] text-muted md:text-[10.5px]">{t('workspace.monitor.groupGpu')}</div>
        {metrics?.gpus?.length ? GPU_METRIC_KEYS.map(row) : <div className="px-[4px] text-muted">{t('workspace.monitor.noGpu')}</div>}
      </div>
      <div className="space-y-[8px] border-t border-border pt-[12px]">
        <div className="flex min-h-[44px] items-center justify-between gap-[8px] md:min-h-0">
          <span className="text-secondary">{t('workspace.monitor.gpuMode')}</span>
          <Segmented value={prefs.gpuMode} onChange={(gpuMode) => prefs.set({ gpuMode })} options={[
            { value: 'avg', label: t('workspace.monitor.gpuModeAvg') },
            { value: 'max', label: t('workspace.monitor.gpuModeMax') },
          ]} />
        </div>
        <div className="flex min-h-[44px] items-center justify-between gap-[8px] md:min-h-0">
          <span className="text-secondary">{t('workspace.monitor.follow')}</span>
          <Switch checked={prefs.followTerminalHost} ariaLabel={t('workspace.monitor.follow')} className="md:scale-75" onCheckedChange={(followTerminalHost) => prefs.set({ followTerminalHost })} />
        </div>
      </div>
    </div>
  )
}
