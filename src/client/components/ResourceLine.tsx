/**
 * ResourceLine.tsx - This server's CPU, memory and disk as one line, for the phone drawer.
 */
import { pickCpu, pickDisk, pickMemory } from '../lib/monitorSeries'
import { meterTone } from '../lib/systemMetrics'
import { LOCAL_HOST_ID, useHostMetricsStore } from '../stores/hostMetricsStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { VALUE_TONE } from './monitor/monitorStyles'

export function ResourceLine() {
  const { t } = useAppTranslation()
  const metrics = useHostMetricsStore((state) => state.metrics[LOCAL_HOST_ID] ?? null)
  const items = [
    [t('workspace.resources.cpu'), metrics && pickCpu(metrics)],
    [t('workspace.resources.memory'), metrics && pickMemory(metrics)],
    [t('workspace.resources.disk'), metrics && pickDisk(metrics)],
  ] as const
  return (
    <div data-testid="resource-line" className="mb-2 flex justify-between text-[11px]">
      {items.map(([label, percent]) => (
        <span key={label} className="flex gap-1">
          <span className="text-secondary">{label}</span>
          <span className={`tabular-nums ${VALUE_TONE[meterTone(percent)] || 'text-primary'}`}>{percent === null ? '--' : `${percent}%`}</span>
        </span>
      ))}
    </div>
  )
}
