/**
 * ResourceMeters.tsx - CPU, memory and disk gauges with a detail popover.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DiskUsage, SystemMetrics } from '@shared/types'
import { CPU_HISTORY_LENGTH, useSystemMetricsStore } from '../stores/systemMetricsStore'
import { formatGb, meterTone, percentOf, primaryDisk, type MeterTone } from '../lib/systemMetrics'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useEscapeToClose } from '../hooks/useEscapeToClose'

const BAR_CLASS: Record<MeterTone, string> = {
  normal: 'bg-accent',
  warn: 'bg-[color:var(--warn)]',
  danger: 'bg-danger',
  empty: 'bg-transparent',
}

const VALUE_CLASS: Record<MeterTone, string> = {
  normal: 'text-primary',
  warn: 'font-medium text-[color:var(--warn)]',
  danger: 'font-medium text-danger',
  empty: 'text-muted',
}

const POPOVER_GAP = 4

function readings(metrics: SystemMetrics | null) {
  const disk = primaryDisk(metrics?.disks ?? null)
  return {
    cpu: metrics?.cpu?.percent ?? null,
    memory: metrics?.memory ? percentOf(metrics.memory.usedBytes, metrics.memory.totalBytes) : null,
    disk: disk ? percentOf(disk.usedBytes, disk.totalBytes) : null,
  }
}

const formatPercent = (percent: number | null) => (percent === null ? '--' : `${percent}%`)

function Bar({ percent, thick = false }: { percent: number | null; thick?: boolean }) {
  return (
    <span className={`block overflow-hidden rounded-full bg-border ${thick ? 'h-1.5 w-full' : 'h-1 w-10'}`}>
      <span
        className={`block h-full rounded-full ${BAR_CLASS[meterTone(percent)]}`}
        style={{ width: `${Math.min(100, percent ?? 0)}%` }}
      />
    </span>
  )
}

function DetailRow({ label, value, percent }: { label: string; value: string; percent: number | null }) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="min-w-0 truncate text-secondary">{label}</span>
      <span className={`shrink-0 tabular-nums ${VALUE_CLASS[meterTone(percent)]}`}>
        {value}  {formatPercent(percent)}
      </span>
    </div>
  )
}

function DiskRow({ disk }: { disk: DiskUsage }) {
  const percent = percentOf(disk.usedBytes, disk.totalBytes)
  return (
    <>
      <DetailRow label={disk.mount} value={`${formatGb(disk.usedBytes, 0)} / ${formatGb(disk.totalBytes, 0)} GB`} percent={percent} />
      <Bar percent={percent} thick />
    </>
  )
}

function CpuHistory({ history }: { history: number[] }) {
  return (
    <div className="flex h-10 items-end gap-px" data-testid="resource-cpu-history">
      {Array.from({ length: CPU_HISTORY_LENGTH - history.length }, (_, index) => (
        <span key={`empty-${index}`} className="flex-1" />
      ))}
      {history.map((percent, index) => (
        <span
          key={index}
          className="min-h-px flex-1 rounded-sm bg-accent"
          style={{ height: `${Math.max(2, percent)}%`, opacity: 0.35 + (0.65 * (index + 1)) / history.length }}
        />
      ))}
    </div>
  )
}

function ResourceDetails({ metrics, history }: { metrics: SystemMetrics | null; history: number[] }) {
  const { t } = useAppTranslation()
  const memory = metrics?.memory ?? null
  const memoryPercent = memory ? percentOf(memory.usedBytes, memory.totalBytes) : null
  const cachePercent = memory ? percentOf(memory.usedBytes + memory.cacheBytes, memory.totalBytes) : null
  const cpu = metrics?.cpu ?? null
  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-primary">{t('workspace.resources.title')}</span>
        {cpu && <span className="text-xs text-muted">{t('workspace.resources.cores', { count: cpu.cores })}</span>}
      </div>
      <section className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-secondary">{t('workspace.resources.cpu')}</span>
          <span className={`tabular-nums ${VALUE_CLASS[meterTone(cpu?.percent ?? null)]}`}>{formatPercent(cpu?.percent ?? null)}</span>
        </div>
        <CpuHistory history={history} />
        {cpu && (
          <div className="text-xs text-muted">
            {t('workspace.resources.load')} {cpu.load.map((value) => value.toFixed(2)).join(' / ')}
          </div>
        )}
      </section>
      <section className="space-y-1.5">
        <DetailRow
          label={t('workspace.resources.memory')}
          value={memory ? `${formatGb(memory.usedBytes)} / ${formatGb(memory.totalBytes)} GB` : ''}
          percent={memoryPercent}
        />
        <span className="relative block h-1.5 overflow-hidden rounded-full bg-border">
          <span className="absolute inset-y-0 left-0 bg-accent/30" style={{ width: `${Math.min(100, cachePercent ?? 0)}%` }} />
          <span className={`absolute inset-y-0 left-0 ${BAR_CLASS[meterTone(memoryPercent)]}`} style={{ width: `${Math.min(100, memoryPercent ?? 0)}%` }} />
        </span>
        {memory && (
          <div className="text-xs text-muted">
            {t('workspace.resources.available')} {formatGb(memory.availableBytes)} GB · {t('workspace.resources.cache')}{' '}
            {formatGb(memory.cacheBytes)} GB · {t('workspace.resources.swap')} {formatGb(memory.swapUsedBytes)} / {formatGb(memory.swapTotalBytes, 0)} GB
          </div>
        )}
      </section>
      <section className="space-y-1.5">
        <div className="text-xs text-secondary">{t('workspace.resources.disk')}</div>
        {metrics?.disks?.length ? (
          metrics.disks.map((disk) => <DiskRow key={disk.mount} disk={disk} />)
        ) : (
          <div className="text-xs text-muted">--</div>
        )}
      </section>
      <div className="text-xs text-muted">{t('workspace.resources.refresh')}</div>
    </div>
  )
}

export default function ResourceMeters() {
  const { t } = useAppTranslation()
  const metrics = useSystemMetricsStore((state) => state.metrics)
  const history = useSystemMetricsStore((state) => state.cpuHistory)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const open = anchor !== null
  useEscapeToClose(open, () => setAnchor(null))

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !popoverRef.current?.contains(target)) setAnchor(null)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const toggle = () => setAnchor(open ? null : rootRef.current?.getBoundingClientRect() ?? null)
  const values = readings(metrics)
  const meters = [
    { key: 'cpu', label: t('workspace.resources.cpu'), percent: values.cpu },
    { key: 'memory', label: t('workspace.resources.memory'), percent: values.memory },
    { key: 'disk', label: t('workspace.resources.disk'), percent: values.disk },
  ]

  return (
    <div ref={rootRef} data-testid="resource-meters" className={`flex shrink-0 items-center gap-1 rounded-md px-1 ${open ? 'bg-hover' : ''}`}>
      {meters.map(({ key, label, percent }) => (
        <button
          key={key}
          type="button"
          data-testid={`resource-meter-${key}`}
          aria-expanded={open}
          onClick={toggle}
          className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] hover:bg-hover"
        >
          <span className="text-secondary">{label}</span>
          <span className="hidden xl:block">
            <Bar percent={percent} />
          </span>
          <span className={`tabular-nums ${VALUE_CLASS[meterTone(percent)]}`}>{formatPercent(percent)}</span>
        </button>
      ))}
      {anchor &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid="resource-popover"
            className="fixed z-[80] w-[340px] rounded-xl border-[1.5px] border-border bg-elevated px-3.5 py-3 shadow-2xl"
            style={{ right: Math.max(8, window.innerWidth - anchor.right), top: anchor.bottom + POPOVER_GAP }}
          >
            <ResourceDetails metrics={metrics} history={history} />
          </div>,
          document.body
        )}
    </div>
  )
}

/** Compact reading for the phone drawer. */
export function ResourceLine() {
  const { t } = useAppTranslation()
  const metrics = useSystemMetricsStore((state) => state.metrics)
  const values = readings(metrics)
  const items = [
    [t('workspace.resources.cpu'), values.cpu],
    [t('workspace.resources.memory'), values.memory],
    [t('workspace.resources.disk'), values.disk],
  ] as const
  return (
    <div data-testid="resource-line" className="mb-2 flex justify-between text-[11px]">
      {items.map(([label, percent]) => (
        <span key={label} className="flex gap-1">
          <span className="text-secondary">{label}</span>
          <span className={`tabular-nums ${VALUE_CLASS[meterTone(percent)]}`}>{formatPercent(percent)}</span>
        </span>
      ))}
    </div>
  )
}
