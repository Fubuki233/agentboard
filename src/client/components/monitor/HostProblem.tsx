/**
 * HostProblem.tsx - Why a machine cannot be read.
 */
import type { MonitorHostState } from '@shared/types'

export default function HostProblem({ host }: { host: MonitorHostState }) {
  if (!host.error) return null
  return (
    <p className="break-words px-[16px] pb-[12px] text-[12px] text-danger" data-testid="monitor-host-error">
      {host.error}
    </p>
  )
}
