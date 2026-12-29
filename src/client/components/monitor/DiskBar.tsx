/**
 * DiskBar.tsx - How full one disk is.
 */
import type { DiskUsage } from '@shared/types'
import { formatGb, meterTone, percentOf } from '../../lib/systemMetrics'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { BAR_TONE, VALUE_TONE } from './monitorStyles'

export default function DiskBar({ disk }: { disk: DiskUsage }) {
  const { t } = useAppTranslation()
  const percent = percentOf(disk.usedBytes, disk.totalBytes)
  const tone = meterTone(percent)
  return (
    <div className="space-y-[6px]" data-testid="monitor-disk">
      <div className="flex items-baseline gap-[8px] tabular-nums">
        <span className="min-w-0 flex-1 truncate text-[13px] text-secondary md:text-[12px]" title={disk.mount}>
          {t('workspace.resources.disk')} {disk.mount}
        </span>
        <span className="shrink-0 text-[12px] text-muted md:text-[11px]">
          {formatGb(disk.usedBytes, 0)} / {formatGb(disk.totalBytes, 0)} GB
        </span>
        <span className={`shrink-0 text-[14px] font-medium md:text-[13px] ${VALUE_TONE[tone] || 'text-primary'}`}>{percent ?? '--'}%</span>
      </div>
      <div className="h-[6px] overflow-hidden rounded-full bg-hover">
        <div className={`h-full rounded-full ${BAR_TONE[tone]}`} style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
      </div>
    </div>
  )
}
