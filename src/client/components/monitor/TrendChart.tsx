/**
 * TrendChart.tsx - One uPlot area chart of the last ten minutes. Charts of the
 * same machine share a cursor, so pointing at one reads all of them at that moment.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type uPlot from 'uplot'
import UplotReact from 'uplot-react'
import 'uplot/dist/uPlot.min.css'
import type { SystemMetrics } from '@shared/types'
import { WINDOW_SEC, type TimelinePoint } from '../../lib/monitorSeries'
import { useThemeStore } from '../../stores/themeStore'
import { useTouchCursor } from './useTouchCursor'

const CURSOR_SYNC_KEY = 'host-monitor'
const FILL_OPACITY = 18
const BORDER_PX = 2
/** Keeps a line at the very top or bottom from being cut in half. */
const EDGE_PX = 1

export interface TrendLine {
  pick: (metrics: SystemMetrics) => number | null
  /** CSS variable the line and its fill are drawn in. */
  color: string
}

interface TrendChartProps {
  label: string
  points: TimelinePoint[]
  lines: TrendLine[]
  /** Value at the top edge. */
  max: number
  /** Draws from -max to max around a middle axis instead of from zero. */
  mirrored?: boolean
  height: number
  /** Fixed width; without it the chart fills its container. */
  width?: number
  /** Turns on the shared cursor and reports the point under it. */
  onHover?: (index: number | null) => void
}

const cssColor = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const faded = (color: string) => `color-mix(in srgb, ${color} ${FILL_OPACITY}%, transparent)`

function useElementWidth(fixed: number | undefined) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(fixed ?? 0)
  useEffect(() => {
    const element = ref.current
    if (fixed !== undefined || !element) return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [fixed])
  return { ref, width: fixed ?? width }
}

export default function TrendChart({ label, points, lines, max, mirrored = false, height, width: fixedWidth, onHover }: TrendChartProps) {
  const theme = useThemeStore((state) => state.theme)
  const { ref, width } = useElementWidth(fixedWidth === undefined ? undefined : fixedWidth - BORDER_PX)
  const innerHeight = height - BORDER_PX
  // Read by uPlot on every draw, so a new scale or handler needs no new chart.
  const live = useRef({ max, onHover })
  live.current = { max, onHover }
  const interactive = Boolean(onHover)
  useTouchCursor(ref, interactive ? CURSOR_SYNC_KEY : null)
  const colors = lines.map((line) => line.color).join(' ')

  const options = useMemo<Omit<uPlot.Options, 'width' | 'height'>>(
    () => ({
      padding: [EDGE_PX, 0, EDGE_PX, 0],
      legend: { show: false },
      cursor: interactive
        ? { y: false, drag: { x: false, y: false }, points: { size: 6 }, sync: { key: CURSOR_SYNC_KEY } }
        : { show: false },
      scales: {
        x: { time: false, range: (_chart, _min, latest) => [latest - WINDOW_SEC, latest] },
        y: { range: () => [mirrored ? -live.current.max : 0, live.current.max] },
      },
      axes: [
        { show: false },
        {
          show: interactive,
          size: 0,
          splits: () => [mirrored ? 0 : live.current.max / 2],
          values: () => [''],
          ticks: { show: false },
          grid: { stroke: () => cssColor('--border'), width: 1 },
        },
      ],
      series: [
        {},
        ...colors.split(' ').map((color) => ({
          stroke: () => cssColor(color),
          fill: () => faded(cssColor(color)),
          width: 1.5,
          points: { show: false },
        })),
      ],
      hooks: { setCursor: [(chart) => live.current.onHover?.(chart.cursor.idx ?? null)] },
    }),
    // Colours are read while drawing; a new theme needs a new chart to draw them again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [colors, interactive, mirrored, theme]
  )

  const data = useMemo<uPlot.AlignedData>(
    () => [
      points.map((point) => point.at),
      ...lines.map((line) => points.map((point) => (point.sample ? line.pick(point.sample) : null))),
    ],
    [points, lines]
  )

  return (
    <div
      ref={ref}
      role="img"
      aria-label={label}
      className={`ab-trend-chart shrink-0 overflow-hidden rounded-[4px] border border-border bg-base ${interactive ? 'touch-pan-y select-none' : ''}`}
      style={{ height, width: fixedWidth }}
    >
      {width > 0 && points.length > 0 && (
        <UplotReact options={{ ...options, width, height: innerHeight }} data={data} />
      )}
    </div>
  )
}
