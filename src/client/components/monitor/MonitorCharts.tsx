/**
 * MonitorCharts.tsx - Large ten-minute charts of one machine, with a switcher
 * for the others. Pointing at a chart shows every reading at that moment.
 */
import { useMemo, useState, type ReactNode } from 'react'
import type { GpuReading, MonitorHostState, SystemMetrics } from '@shared/types'
import { formatRateWithUnit } from '../../lib/hostMetricKeys'
import {
  WINDOW_SEC,
  buildTimeline,
  peakRate,
  pickCpu,
  pickGpu,
  pickMemory,
  pickVram,
  rateScale,
  type TimelinePoint,
} from '../../lib/monitorSeries'
import { formatGb, meterTone } from '../../lib/systemMetrics'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import { useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import DiskBar from './DiskBar'
import HostProblem from './HostProblem'
import { NETWORK_LINES, percentLines } from './monitorLines'
import { STATUS_DOT, VALUE_TONE } from './monitorStyles'
import TrendChart from './TrendChart'

const CHART_HEIGHT = 60
const NO_SAMPLES: SystemMetrics[] = []
/** The moment label stays clear of the ends of the axis. */
const MOMENT_EDGE_PERCENT = 32

function HostSwitcher({ hosts, current, onSelect }: { hosts: MonitorHostState[]; current: string; onSelect: (id: string) => void }) {
  return (
    <div
      className="grid gap-[2px] rounded-[8px] border border-border bg-base p-[2px] md:rounded-[6px]"
      style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(88px, 1fr))' }}
      data-testid="monitor-host-switcher"
    >
      {hosts.map((host) => (
        <button
          key={host.id}
          type="button"
          aria-pressed={host.id === current}
          onClick={() => onSelect(host.id)}
          className={`flex h-[44px] min-w-0 items-center justify-center gap-[6px] rounded-[6px] px-[8px] text-[14px] transition-colors md:h-[26px] md:rounded-[4px] md:text-[12px] ${
            host.id === current ? 'bg-hover font-medium text-primary' : 'text-secondary hover:text-primary'
          }`}
        >
          <span className={`size-[6px] shrink-0 rounded-full ${STATUS_DOT[host.status]}`} />
          <span className="truncate">{host.name}</span>
        </button>
      ))}
    </div>
  )
}

function Metric({ name, value, chart, detail, extra }: {
  name: string
  value: ReactNode
  chart: ReactNode
  detail?: ReactNode
  extra?: ReactNode
}) {
  return (
    <section className="space-y-[4px] tabular-nums">
      <div className="flex items-baseline justify-between gap-[8px] text-[14px] font-medium text-primary md:text-[13px]">
        <span className="text-[13px] font-normal text-secondary md:text-[12px]">{name}</span>
        <span className="flex shrink-0 gap-[12px]">{value}</span>
      </div>
      {chart}
      {(detail || extra) && (
        <div className="flex justify-between gap-[8px] text-[12px] text-muted md:text-[11px]">
          <span className="truncate">{detail}</span>
          <span className="shrink-0">{extra}</span>
        </div>
      )}
    </section>
  )
}

const watts = (gpu: GpuReading) => gpu.powerW !== null && gpu.powerLimitW !== null && `${Math.round(gpu.powerW)} / ${Math.round(gpu.powerLimitW)} W`
const degrees = (gpu: GpuReading) => gpu.temperatureC !== null && `${gpu.temperatureC}°`

/** One line per card, for machines with several. */
function GpuCards({ gpus }: { gpus: GpuReading[] }) {
  return (
    <div className="space-y-[2px]" data-testid="monitor-gpu-cards">
      {gpus.map((gpu) => (
        <div key={gpu.index} className="flex gap-[8px] text-[12px] tabular-nums text-muted md:text-[11px]">
          <span className="min-w-0 flex-1 truncate" title={gpu.name}>{gpu.index} {gpu.name}</span>
          <span>{watts(gpu)}</span>
          <span>{degrees(gpu)}</span>
          <span className={`w-[36px] text-right ${VALUE_TONE[meterTone(gpu.utilPercent)] || 'text-secondary'}`}>{gpu.utilPercent ?? '--'}%</span>
        </div>
      ))}
    </div>
  )
}

/** The ends of the axis, and how long ago the moment under the cursor was. */
function TimeAxis({ points, hovered }: { points: TimelinePoint[]; hovered: number | null }) {
  const { t } = useAppTranslation()
  const latest = points[points.length - 1]?.at ?? 0
  const moment = hovered === null ? undefined : points[hovered]
  const ago = moment ? latest - moment.at : 0
  const position = moment ? 100 - (ago / WINDOW_SEC) * 100 : null
  const label = ago < 60
    ? t('workspace.monitor.secondsAgo', { count: Math.round(ago) })
    : t('workspace.monitor.minutesAgo', { count: Math.round(ago / 60) })
  return (
    <div className="relative flex justify-between text-[12px] text-muted md:text-[11px]" data-testid="monitor-time-axis">
      <span className={position !== null && position < MOMENT_EDGE_PERCENT ? 'invisible' : ''}>
        {t('workspace.monitor.minutesAgo', { count: WINDOW_SEC / 60 })}
      </span>
      {position !== null && (
        <span
          className="absolute -translate-x-1/2 font-medium text-primary"
          style={{ left: `${Math.max(10, Math.min(90, position))}%` }}
          data-testid="monitor-moment"
        >
          {label}
        </span>
      )}
      <span className={position !== null && position > 100 - MOMENT_EDGE_PERCENT ? 'invisible' : ''}>{t('workspace.monitor.now')}</span>
    </div>
  )
}

function HostCharts({ hostId }: { hostId: string }) {
  const { t } = useAppTranslation()
  const samples = useHostMetricsStore((state) => state.samples[hostId] ?? NO_SAMPLES)
  const points = useMemo(() => buildTimeline(samples), [samples])
  const [hovered, setHovered] = useState<number | null>(null)
  const latest = samples[samples.length - 1]
  if (!latest) return null
  const metrics = (hovered !== null && points[hovered]?.sample) || latest
  const { cpu, memory, network } = metrics
  const gpus = metrics.gpus ?? []
  const scale = rateScale(peakRate(points))

  const percentMetric = (name: string, pick: (metrics: SystemMetrics) => number | null, detail?: ReactNode, extra?: ReactNode) => {
    const percent = pick(metrics)
    return (
      <Metric
        name={name}
        value={<span className={VALUE_TONE[meterTone(percent)]}>{percent === null ? '--' : `${percent}%`}</span>}
        chart={
          <TrendChart label={name} points={points} lines={percentLines(pick, meterTone(pick(latest)))} max={100} height={CHART_HEIGHT} onHover={setHovered} />
        }
        detail={detail}
        extra={extra}
      />
    )
  }
  const total = (values: Array<number | null>) => values.reduce<number>((sum, value) => sum + (value ?? 0), 0)

  return (
    <div className="space-y-[14px] px-[16px] pb-[16px] pt-[12px]">
      {cpu && percentMetric(
        t('workspace.resources.cpu'),
        pickCpu,
        `${t('workspace.resources.load')} ${cpu.load.map((value) => value.toFixed(2)).join(' / ')}`,
        t('workspace.resources.cores', { count: cpu.cores })
      )}
      {memory && percentMetric(
        t('workspace.resources.memory'),
        pickMemory,
        `${formatGb(memory.usedBytes)} / ${formatGb(memory.totalBytes)} GB`,
        memory.swapTotalBytes > 0 && `${t('workspace.resources.swap')} ${formatGb(memory.swapUsedBytes)} / ${formatGb(memory.swapTotalBytes, 0)} GB`
      )}
      {gpus.length > 0 && percentMetric('GPU', pickGpu, gpus.length === 1 && watts(gpus[0]), gpus.length === 1 && degrees(gpus[0]))}
      {gpus.length > 1 && <GpuCards gpus={gpus} />}
      {gpus.length > 0 && pickVram(metrics) !== null && percentMetric(
        t('workspace.monitor.metric.vram'),
        pickVram,
        `${formatGb(total(gpus.map((gpu) => gpu.memUsedBytes)))} / ${formatGb(total(gpus.map((gpu) => gpu.memTotalBytes)))} GB`
      )}
      {network && (
        <Metric
          name={t('workspace.monitor.network')}
          value={
            <>
              <span>↓ {formatRateWithUnit(network.rxBytesPerSec)}</span>
              <span className="font-normal text-secondary">↑ {formatRateWithUnit(network.txBytesPerSec)}</span>
            </>
          }
          chart={
            <div className="relative">
              <TrendChart
                label={t('workspace.monitor.network')}
                points={points}
                lines={NETWORK_LINES}
                max={scale}
                mirrored
                height={CHART_HEIGHT}
                onHover={setHovered}
              />
              <span className="pointer-events-none absolute left-[6px] top-[4px] text-[10px] leading-[12px] text-muted">{formatRateWithUnit(scale)}</span>
            </div>
          }
        />
      )}
      <TimeAxis points={points} hovered={hovered} />
      {latest.disks?.map((disk) => <DiskBar key={disk.mount} disk={disk} />)}
    </div>
  )
}

export default function MonitorCharts() {
  const hosts = useHostMetricsStore((state) => state.hosts)
  const chosenId = useMonitorPrefsStore((state) => state.chartHostId)
  const showChart = useMonitorPrefsStore((state) => state.showChart)
  const host = hosts.find((candidate) => candidate.id === chosenId) ?? hosts[0]
  if (!host) return null
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="monitor-charts">
      {hosts.length > 1 && (
        <div className="px-[16px] pt-[10px]">
          <HostSwitcher hosts={hosts} current={host.id} onSelect={showChart} />
        </div>
      )}
      {host.status === 'error' && <div className="pt-[12px]"><HostProblem host={host} /></div>}
      <HostCharts key={host.id} hostId={host.id} />
    </div>
  )
}
