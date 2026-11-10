/**
 * MetricIcon.tsx - One line icon per monitor metric, so cells need no text label.
 * Untitled UI covers most; memory, GPU, VRAM and network are drawn to match.
 */
import type { ComponentType, SVGProps } from 'react'
import {
  ActivityIcon,
  CpuChip01Icon,
  HardDriveIcon,
  Recording01Icon,
  Speedometer03Icon,
  SwitchVertical01Icon,
  Thermometer02Icon,
  ZapIcon,
} from '@untitledui-icons/react/line'
import type { MetricKey } from '../../lib/hostMetricKeys'

type IconProps = SVGProps<SVGSVGElement>

function LineIcon({ d, ...props }: IconProps & { d: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d={d} />
    </svg>
  )
}

const RAM = 'M2.5 7.5h19v8h-19z M6 15.5v3 M10 15.5v3 M14 15.5v3 M18 15.5v3 M6 10.5h2.5v2H6z M10.75 10.5h2.5v2h-2.5z M15.5 10.5H18v2h-2.5z'
const GPU = 'M2 5v15 M2 6.5h18.5v10H2 M8 11.5a3 3 0 106 0 3 3 0 10-6 0 M16.5 9v5 M5 16.5v3h5v-3'
const VRAM = 'M2 5v15 M2 6.5h18.5v10H2 M5 9.5h3v3.5H5z M10 9.5h3v3.5h-3z M15 9.5h3v3.5h-3z M5 16.5v3h5v-3'
const NET = 'M7 4v15m0 0l-3.5-3.5M7 19l3.5-3.5M17 20V5m0 0l-3.5 3.5M17 5l3.5 3.5'

const ICONS: Record<MetricKey, ComponentType<IconProps>> = {
  cpu: CpuChip01Icon,
  ram: (props) => <LineIcon d={RAM} {...props} />,
  swap: SwitchVertical01Icon,
  disk: HardDriveIcon,
  net: (props) => <LineIcon d={NET} {...props} />,
  load: ActivityIcon,
  gpu: (props) => <LineIcon d={GPU} {...props} />,
  vram: (props) => <LineIcon d={VRAM} {...props} />,
  gpuTemp: Thermometer02Icon,
  gpuPower: ZapIcon,
  gpuClock: Speedometer03Icon,
  memClock: Recording01Icon,
}

export default function MetricIcon({ metricKey, size = 12, ...props }: IconProps & { metricKey: MetricKey; size?: number }) {
  const Icon = ICONS[metricKey]
  return <Icon width={size} height={size} data-testid={`metric-icon-${metricKey}`} {...props} />
}
