/**
 * MetricCell.tsx - Icon + mini histogram (+ value) for one metric of one host.
 * Bars are samples over time, newest on the right; in per-GPU mode each bar is
 * one card's current load on a track. Compact density shows the value only
 * once the metric reaches the warning threshold, but always keeps its slot so
 * the top bar does not change width as a metric crosses the threshold.
 */
import type { MetricKey } from '../../lib/hostMetricKeys'
import { meterTone, type MeterTone } from '../../lib/systemMetrics'
import MetricIcon from './MetricIcon'
import type { MonitorDensity } from '../../stores/monitorPrefsStore'

export const HISTOGRAM_BARS = 14
const BAR_WIDTH = 2
const BAR_GAP = 1
const GPU_BAR_WIDTH = 3
const GPU_BAR_GAP = 2
const HEIGHT = 14

const FILL: Record<MeterTone, string> = {
  normal: 'var(--accent)',
  warn: 'var(--warn)',
  danger: 'var(--danger)',
  empty: 'var(--border)',
}

const ICON_CLASS: Record<MeterTone, string> = {
  normal: 'text-muted',
  warn: 'text-[color:var(--warn)]',
  danger: 'text-danger',
  empty: 'text-muted opacity-50',
}

const VALUE_CLASS: Record<MeterTone, string> = {
  normal: 'text-primary',
  warn: 'font-medium text-[color:var(--warn)]',
  danger: 'font-medium text-danger',
  empty: 'text-muted',
}

const VALUE_SLOT = 'min-w-[2.6em] whitespace-nowrap text-right text-[11px] tabular-nums'

function TimeBars({ values }: { values: number[] }) {
  const width = HISTOGRAM_BARS * (BAR_WIDTH + BAR_GAP) - BAR_GAP
  const offset = (HISTOGRAM_BARS - values.length) * (BAR_WIDTH + BAR_GAP)
  return (
    <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} data-testid="metric-histogram" aria-hidden="true">
      {values.map((value, index) => {
        const height = Math.max(1, (Math.min(100, value) / 100) * HEIGHT)
        return (
          <rect
            key={index}
            data-testid="metric-bar"
            x={offset + index * (BAR_WIDTH + BAR_GAP)}
            y={HEIGHT - height}
            width={BAR_WIDTH}
            height={height}
            rx={0.5}
            fill={FILL[meterTone(value)]}
            fillOpacity={0.35 + (0.65 * (index + 1)) / values.length}
          />
        )
      })}
    </svg>
  )
}

function GpuBars({ values }: { values: number[] }) {
  const width = values.length * (GPU_BAR_WIDTH + GPU_BAR_GAP) - GPU_BAR_GAP
  return (
    <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} data-testid="metric-histogram" aria-hidden="true">
      {values.map((value, index) => {
        const x = index * (GPU_BAR_WIDTH + GPU_BAR_GAP)
        const height = Math.max(1, (Math.min(100, value) / 100) * HEIGHT)
        return (
          <g key={index} data-testid="metric-gpu-bar">
            <rect x={x} y={0} width={GPU_BAR_WIDTH} height={HEIGHT} rx={0.8} fill="var(--border)" />
            <rect x={x} y={HEIGHT - height} width={GPU_BAR_WIDTH} height={height} rx={0.8} fill={FILL[meterTone(value)]} />
          </g>
        )
      })}
    </svg>
  )
}

interface MetricCellProps {
  metricKey: MetricKey
  name: string
  percent: number | null
  label: string
  history: number[]
  perGpu?: number[]
  density: MonitorDensity
}

export default function MetricCell({ metricKey, name, percent, label, history, perGpu, density }: MetricCellProps) {
  const tone = meterTone(percent)
  const showValue = density === 'standard' || tone === 'warn' || tone === 'danger'
  return (
    <span data-testid={`metric-cell-${metricKey}`} title={`${name}: ${label}`} className="flex items-center gap-1">
      <MetricIcon metricKey={metricKey} className={ICON_CLASS[tone]} />
      {perGpu && perGpu.length > 1 ? <GpuBars values={perGpu} /> : <TimeBars values={history.slice(-HISTOGRAM_BARS)} />}
      {showValue ? (
        <span data-testid="metric-value" className={`${VALUE_SLOT} ${VALUE_CLASS[tone]}`}>
          {label}
        </span>
      ) : (
        <span data-testid="metric-value-slot" className={VALUE_SLOT} aria-hidden="true" />
      )}
    </span>
  )
}
