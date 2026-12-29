/**
 * monitorStyles.ts - Shared class names for monitor host status and reading tones.
 */
import type { MonitorHostStatus } from '@shared/types'
import type { MeterTone } from '../../lib/systemMetrics'

export const STATUS_DOT: Record<MonitorHostStatus, string> = {
  ok: 'bg-[color:var(--waiting)]',
  connecting: 'bg-[color:var(--warn)] animate-pulse',
  error: 'bg-danger',
  idle: 'bg-border',
}

/** The dot that points at the monitor. */
export const ALERT_DOT: Record<'danger' | 'warn', string> = {
  danger: 'bg-danger',
  warn: 'bg-[color:var(--warn)]',
}

/** Numbers: only a high reading gets a colour of its own. */
export const VALUE_TONE: Record<MeterTone, string> = {
  normal: '',
  warn: 'text-[color:var(--warn)]',
  danger: 'text-danger',
  empty: 'text-muted',
}

export const ICON_TONE: Record<MeterTone, string> = { ...VALUE_TONE, normal: 'text-muted' }

export const BAR_TONE: Record<MeterTone, string> = {
  normal: 'bg-accent',
  warn: 'bg-[color:var(--warn)]',
  danger: 'bg-danger',
  empty: 'bg-transparent',
}

/** The CSS variable a chart line is drawn in. */
export const CHART_COLOR: Record<MeterTone, string> = {
  normal: '--accent',
  warn: '--warn',
  danger: '--danger',
  empty: '--accent',
}
