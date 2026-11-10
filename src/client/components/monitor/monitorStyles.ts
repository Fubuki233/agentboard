/**
 * monitorStyles.ts - Shared class names for monitor host status.
 */
import type { MonitorHostStatus } from '@shared/types'

export const STATUS_DOT: Record<MonitorHostStatus, string> = {
  ok: 'bg-[color:var(--waiting)]',
  connecting: 'bg-[color:var(--warn)] animate-pulse',
  error: 'bg-danger',
  idle: 'bg-border',
}
