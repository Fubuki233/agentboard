/**
 * MonitorList.tsx - Every monitored machine under one another, each with a small
 * ten-minute trend beside its readings.
 */
import { useMemo, type ReactNode } from 'react'
import { ChevronDownIcon, ChevronRightIcon } from '@untitledui-icons/react/line'
import type { MonitorHostState, SystemMetrics } from '@shared/types'
import { formatRateWithUnit } from '../../lib/hostMetricKeys'
import {
  buildTimeline,
  peakRate,
  pickCpu,
  pickGpu,
  pickMemory,
  pickVram,
  rateScale,
  type TimelinePoint,
} from '../../lib/monitorSeries'
import { formatGb, meterTone, primaryDisk } from '../../lib/systemMetrics'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import { useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import DiskBar from './DiskBar'
import HostProblem from './HostProblem'
import { NETWORK_LINES, percentLines } from './monitorLines'
import { STATUS_DOT, VALUE_TONE } from './monitorStyles'
import TrendChart from './TrendChart'

const TREND_WIDTH = 68
const TREND_HEIGHT = 36
const NO_SAMPLES: SystemMetrics[] = []

function Row({ chart, name, value, tone, detail, extra }: {
  chart: ReactNode
  name: string
  value: string
  tone?: string
  detail?: ReactNode
  extra?: ReactNode
}) {
  return (
    <div className="flex h-[48px] items-center gap-[12px] md:h-[46px]">
      {chart}
      <div className="min-w-0 flex-1 tabular-nums">
        <div className="flex items-baseline justify-between gap-[8px]">
          <span className="truncate text-[13px] text-secondary md:text-[12px]">{name}</span>
          <span className={`shrink-0 text-[14px] font-medium md:text-[13px] ${tone || 'text-primary'}`}>{value}</span>
        </div>
        <div className="flex h-[18px] items-baseline justify-between gap-[8px] text-[12px] text-muted md:h-[16px] md:text-[11px]">
          <span className="truncate">{detail}</span>
          <span className="shrink-0">{extra}</span>
        </div>
      </div>
    </div>
  )
}

function PercentRow({ name, pick, metrics, points, detail, extra }: {
  name: string
  pick: (metrics: SystemMetrics) => number | null
  metrics: SystemMetrics
  points: TimelinePoint[]
  detail?: ReactNode
  extra?: ReactNode
}) {
  const percent = pick(metrics)
  const tone = meterTone(percent)
  return (
    <Row
      chart={<TrendChart label={name} points={points} lines={percentLines(pick, tone)} max={100} width={TREND_WIDTH} height={TREND_HEIGHT} />}
      name={name}
      value={percent === null ? '--' : `${percent}%`}
      tone={VALUE_TONE[tone]}
      detail={detail}
      extra={extra}
    />
  )
}

function HostReadings({ hostId, metrics }: { hostId: string; metrics: SystemMetrics }) {
  const { t } = useAppTranslation()
  const samples = useHostMetricsStore((state) => state.samples[hostId] ?? NO_SAMPLES)
  const points = useMemo(() => buildTimeline(samples), [samples])
  const { cpu, memory, network } = metrics
  const gpus = metrics.gpus ?? []
  const temperatures = gpus.map((gpu) => gpu.temperatureC).filter((value) => value !== null)
  const vram = pickVram(metrics)
  const disk = primaryDisk(metrics.disks)
  return (
    <div className="px-[16px] pb-[16px]">
      {cpu && (
        <PercentRow
          name={t('workspace.resources.cpu')}
          pick={pickCpu}
          metrics={metrics}
          points={points}
          detail={`${t('workspace.resources.load')} ${cpu.load[0].toFixed(2)}`}
        />
      )}
      {memory && (
        <PercentRow
          name={t('workspace.resources.memory')}
          pick={pickMemory}
          metrics={metrics}
          points={points}
          detail={`${formatGb(memory.usedBytes)} / ${formatGb(memory.totalBytes)} GB`}
        />
      )}
      {gpus.length > 0 && (
        <PercentRow
          name={gpus.length > 1 ? `GPU ×${gpus.length}` : 'GPU'}
          pick={pickGpu}
          metrics={metrics}
          points={points}
          detail={vram !== null && `${t('workspace.monitor.metric.vram')} ${vram}%`}
          extra={temperatures.length > 0 && `${Math.max(...temperatures)}°`}
        />
      )}
      {network && (
        <Row
          chart={
            <TrendChart
              label={t('workspace.monitor.network')}
              points={points}
              lines={NETWORK_LINES}
              max={rateScale(peakRate(points))}
              mirrored
              width={TREND_WIDTH}
              height={TREND_HEIGHT}
            />
          }
          name={t('workspace.monitor.network')}
          value={`↓ ${formatRateWithUnit(network.rxBytesPerSec)}`}
          extra={`↑ ${formatRateWithUnit(network.txBytesPerSec)}`}
        />
      )}
      {disk && (
        <div className="pt-[6px]">
          <DiskBar disk={disk} />
        </div>
      )}
    </div>
  )
}

function HostSection({ host }: { host: MonitorHostState }) {
  const { t } = useAppTranslation()
  const metrics = useHostMetricsStore((state) => state.metrics[host.id] ?? null)
  const folded = useMonitorPrefsStore((state) => state.foldedHostIds.includes(host.id))
  const toggleFold = useMonitorPrefsStore((state) => state.toggleFold)
  const Chevron = folded ? ChevronRightIcon : ChevronDownIcon
  const online = host.status !== 'error'
  return (
    <section className="border-b border-border" data-testid={`monitor-host-${host.id}`}>
      <button
        type="button"
        aria-expanded={!folded}
        onClick={() => toggleFold(host.id)}
        className="flex h-[44px] w-full items-center gap-[8px] pl-[14px] pr-[16px] text-left md:h-[36px] md:pl-[10px]"
      >
        <Chevron width={13} height={13} className="shrink-0 text-muted" />
        <span className={`size-[7px] shrink-0 rounded-full ${STATUS_DOT[host.status]}`} />
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-primary md:text-[13px]">{host.name}</span>
        {online && metrics?.cpu ? (
          <span className="shrink-0 text-[12px] text-muted md:text-[11px]">{t('workspace.resources.cores', { count: metrics.cpu.cores })}</span>
        ) : (
          <span className={`shrink-0 text-[12px] md:text-[11px] ${online ? 'text-muted' : 'text-danger'}`}>{t(`workspace.monitor.status.${host.status}`)}</span>
        )}
      </button>
      {!folded && (online ? metrics && <HostReadings hostId={host.id} metrics={metrics} /> : <HostProblem host={host} />)}
    </section>
  )
}

export default function MonitorList() {
  const hosts = useHostMetricsStore((state) => state.hosts)
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="monitor-list">
      {hosts.map((host) => <HostSection key={host.id} host={host} />)}
    </div>
  )
}
