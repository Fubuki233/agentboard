/**
 * MonitorSettings.tsx - Per-host metric choice (up to four, ordered) and the
 * display options of the top-bar monitor.
 */
import { ArrowDownIcon, ArrowUpIcon } from '@untitledui-icons/react/line'
import {
  GPU_METRIC_KEYS,
  SYSTEM_METRIC_KEYS,
  availableMetrics,
  defaultMetrics,
  type MetricKey,
} from '../../lib/hostMetricKeys'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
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
    <div className="flex self-start overflow-hidden rounded-md border border-border">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          onClick={() => onChange(option.value)}
          className={`px-2.5 py-1 text-[11px] ${option.value === value ? 'bg-hover text-primary' : 'text-secondary hover:text-primary'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export default function MonitorSettings({ hostId, onHostChange }: { hostId: string; onHostChange: (id: string) => void }) {
  const { t } = useAppTranslation()
  const hosts = useHostMetricsStore((state) => state.hosts)
  const metrics = useHostMetricsStore((state) => state.metrics[hostId] ?? null)
  const prefs = useMonitorPrefsStore()
  const fallback = defaultMetrics(metrics)
  const chosen = prefs.metricsByHost[hostId] ?? fallback
  const available = availableMetrics(metrics)
  const host = hosts.find((candidate) => candidate.id === hostId)
  const autoPins = hosts.filter((candidate) => candidate.id !== 'local').map((candidate) => candidate.id)
  const isPinned = prefs.pinsCustomized ? prefs.pinnedHostIds.includes(hostId) : autoPins.slice(0, MAX_PINNED_HOSTS).includes(hostId)
  /** The first manual toggle starts from what the top bar shows automatically. */
  const pinHost = () => {
    if (!prefs.pinsCustomized) prefs.set({ pinnedHostIds: autoPins.slice(0, MAX_PINNED_HOSTS), pinsCustomized: true })
    useMonitorPrefsStore.getState().togglePin(hostId)
  }

  const row = (key: MetricKey) => {
    const on = chosen.includes(key)
    const index = chosen.indexOf(key)
    const disabled = !available.includes(key) || (!on && chosen.length >= MAX_METRICS_PER_HOST)
    return (
      <div key={key} className={`flex items-center gap-2 rounded px-1 py-1 text-xs ${disabled && !on ? 'opacity-40' : ''}`} data-testid={`monitor-metric-${key}`}>
        <MetricIcon metricKey={key} size={14} className="text-secondary" />
        <span className="flex-1 text-primary">{t(`workspace.monitor.metric.${key}`)}</span>
        {on && (
          <>
            <button type="button" className="text-muted hover:text-primary disabled:opacity-30" disabled={index === 0} onClick={() => prefs.moveMetric(hostId, index, index - 1)} aria-label="up">
              <ArrowUpIcon width={12} height={12} />
            </button>
            <button type="button" className="text-muted hover:text-primary disabled:opacity-30" disabled={index === chosen.length - 1} onClick={() => prefs.moveMetric(hostId, index, index + 1)} aria-label="down">
              <ArrowDownIcon width={12} height={12} />
            </button>
          </>
        )}
        <Switch checked={on} disabled={disabled && !on} ariaLabel={t(`workspace.monitor.metric.${key}`)} className="scale-75" onCheckedChange={() => prefs.toggleMetric(hostId, key, fallback)} />
      </div>
    )
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap gap-1.5">
        {hosts.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            onClick={() => onHostChange(candidate.id)}
            className={`rounded-md border px-2 py-0.5 text-[11px] ${candidate.id === hostId ? 'border-[color:var(--accent)] bg-hover text-primary' : 'border-border text-secondary'}`}
          >
            {candidate.name}
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <span className="font-medium text-primary">{t('workspace.monitor.metricsFor', { name: host?.name ?? hostId })}</span>
        <span className="text-muted">{t('workspace.monitor.metricLimit', { count: chosen.length, max: MAX_METRICS_PER_HOST })}</span>
      </div>
      {hostId !== 'local' && (
        <div className="flex items-center justify-between rounded px-1 text-xs">
          <span className="text-secondary">{t('workspace.monitor.pin')}</span>
          <Switch checked={isPinned} ariaLabel={t('workspace.monitor.pin')} className="scale-75" onCheckedChange={() => pinHost()} />
        </div>
      )}
      <div>
        <div className="px-1 pb-1 text-[10.5px] text-muted">{t('workspace.monitor.groupSystem')}</div>
        {SYSTEM_METRIC_KEYS.map(row)}
      </div>
      <div>
        <div className="px-1 pb-1 text-[10.5px] text-muted">{t('workspace.monitor.groupGpu')}</div>
        {metrics?.gpus?.length ? GPU_METRIC_KEYS.map(row) : <div className="px-1 text-muted">{t('workspace.monitor.noGpu')}</div>}
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        <div className="space-y-1">
          <div className="text-muted">{t('workspace.monitor.gpuMode')}</div>
          <Segmented value={prefs.gpuMode} onChange={(gpuMode) => prefs.set({ gpuMode })} options={[
            { value: 'avg', label: t('workspace.monitor.gpuModeAvg') },
            { value: 'max', label: t('workspace.monitor.gpuModeMax') },
            { value: 'cards', label: t('workspace.monitor.gpuModeCards') },
          ]} />
        </div>
        <div className="space-y-1">
          <div className="text-muted">{t('workspace.monitor.window')}</div>
          <Segmented value={prefs.histogramWindowSec} onChange={(histogramWindowSec) => prefs.set({ histogramWindowSec })} options={[
            { value: 30, label: '30s' },
            { value: 120, label: '2m' },
            { value: 600, label: '10m' },
          ]} />
        </div>
        <div className="space-y-1">
          <div className="text-muted">{t('workspace.monitor.density')}</div>
          <Segmented value={prefs.density} onChange={(density) => prefs.set({ density })} options={[
            { value: 'compact', label: t('workspace.monitor.densityCompact') },
            { value: 'standard', label: t('workspace.monitor.densityStandard') },
          ]} />
        </div>
        <div className="space-y-1">
          <div className="text-muted">{t('workspace.monitor.placement')}</div>
          <Segmented value={prefs.placement} onChange={(placement) => prefs.set({ placement })} options={[
            { value: 'topbar', label: t('workspace.monitor.placementTopbar') },
            { value: 'strip', label: t('workspace.monitor.placementStrip') },
          ]} />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-secondary">{t('workspace.monitor.follow')}</span>
          <Switch checked={prefs.followTerminalHost} ariaLabel={t('workspace.monitor.follow')} className="scale-75" onCheckedChange={(followTerminalHost) => prefs.set({ followTerminalHost })} />
        </div>
      </div>
    </div>
  )
}
