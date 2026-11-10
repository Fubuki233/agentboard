/**
 * MonitorPopover.tsx - The resource monitor popover: host chips, the chosen
 * host's CPU / memory / disk / network / GPU detail, plus settings and host
 * management views.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeftIcon, Server01Icon, Settings01Icon } from '@untitledui-icons/react/line'
import type { GpuReading, SystemMetrics } from '@shared/types'
import { CPU_HISTORY_LENGTH } from '../../stores/systemMetricsStore'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import { formatRate } from '../../lib/hostMetricKeys'
import { formatGb, meterTone, percentOf } from '../../lib/systemMetrics'
import { LOCAL_HOST_ID } from '../../lib/monitorHosts'
import { useEscapeToClose } from '../../hooks/useEscapeToClose'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { ResourceDetails } from '../ResourceMeters'
import MonitorSettings from './MonitorSettings'
import MonitorHostManager from './MonitorHostManager'
import { STATUS_DOT } from './monitorStyles'

const POPOVER_GAP = 4
type View = 'detail' | 'settings' | 'hosts'

const TONE_TEXT = { normal: 'text-primary', warn: 'text-[color:var(--warn)]', danger: 'text-danger', empty: 'text-muted' }

function GpuRow({ gpu }: { gpu: GpuReading }) {
  const { t } = useAppTranslation()
  const memPercent = gpu.memUsedBytes !== null && gpu.memTotalBytes ? percentOf(gpu.memUsedBytes, gpu.memTotalBytes) : null
  const fmtClock = (mhz: number | null) => (mhz === null ? '--' : `${mhz}`)
  return (
    <div className="space-y-1 text-xs" data-testid="monitor-gpu-row">
      <div className="flex justify-between gap-2">
        <span className="truncate text-secondary">#{gpu.index} {gpu.name}</span>
        <span className={`shrink-0 tabular-nums ${TONE_TEXT[meterTone(gpu.utilPercent)]}`}>{gpu.utilPercent ?? '--'}%</span>
      </div>
      <div className="flex justify-between gap-2 text-muted tabular-nums">
        <span className={TONE_TEXT[meterTone(memPercent)]}>
          {gpu.memUsedBytes !== null && gpu.memTotalBytes !== null ? `${formatGb(gpu.memUsedBytes)} / ${formatGb(gpu.memTotalBytes)} GB` : '--'}
        </span>
        <span>{gpu.temperatureC ?? '--'}° · {gpu.powerW === null ? '--' : Math.round(gpu.powerW)}/{gpu.powerLimitW === null ? '--' : Math.round(gpu.powerLimitW)} W</span>
      </div>
      <div className="text-muted tabular-nums">
        {t('workspace.monitor.clocks')} {fmtClock(gpu.coreClockMhz)} / {fmtClock(gpu.memClockMhz)} MHz
      </div>
    </div>
  )
}

function ExtraDetails({ metrics }: { metrics: SystemMetrics | null }) {
  const { t } = useAppTranslation()
  return (
    <>
      {metrics?.network && (
        <div className="flex justify-between text-xs">
          <span className="text-secondary">{t('workspace.monitor.network')}</span>
          <span className="tabular-nums text-primary">
            ↓ {formatRate(metrics.network.rxBytesPerSec)}/s · ↑ {formatRate(metrics.network.txBytesPerSec)}/s
          </span>
        </div>
      )}
      {metrics?.gpus && metrics.gpus.length > 0 && (
        <section className="space-y-2">
          <div className="text-xs text-secondary">{t('workspace.monitor.gpus')}</div>
          {metrics.gpus.map((gpu) => <GpuRow key={gpu.index} gpu={gpu} />)}
        </section>
      )}
    </>
  )
}

interface MonitorPopoverProps {
  initialHostId: string
  anchor: DOMRect
  onClose: () => void
}

export default function MonitorPopover({ initialHostId, anchor, onClose }: MonitorPopoverProps) {
  const { t } = useAppTranslation()
  const [hostId, setHostId] = useState(initialHostId)
  const [view, setView] = useState<View>('detail')
  const hosts = useHostMetricsStore((state) => state.hosts)
  const allMetrics = useHostMetricsStore((state) => state.metrics)
  const cpuHistory = useHostMetricsStore((state) => state.history[hostId]?.cpu ?? [])
  const ref = useRef<HTMLDivElement>(null)
  useEscapeToClose(true, onClose)

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [onClose])

  const host = hosts.find((candidate) => candidate.id === hostId)
  const metrics = allMetrics[hostId] ?? null
  const iconButton = 'rounded p-1 text-muted hover:bg-hover hover:text-primary'

  return createPortal(
    <div
      ref={ref}
      data-testid="monitor-popover"
      className="fixed z-[80] max-h-[80vh] w-[380px] overflow-y-auto rounded-xl border-[1.5px] border-border bg-elevated px-3.5 py-3 shadow-2xl"
      style={{ right: Math.max(8, window.innerWidth - anchor.right), top: anchor.bottom + POPOVER_GAP }}
    >
      <div className="mb-3 flex items-center gap-2">
        {view !== 'detail' && (
          <button type="button" className={iconButton} aria-label={t('workspace.monitor.back')} onClick={() => setView('detail')}>
            <ArrowLeftIcon width={14} height={14} />
          </button>
        )}
        <span className="flex-1 text-sm font-medium text-primary">
          {view === 'settings' ? t('workspace.monitor.settings') : view === 'hosts' ? t('workspace.monitor.manageHosts') : t('workspace.resources.title')}
        </span>
        {view === 'detail' && (
          <>
            <button type="button" data-testid="monitor-open-hosts" className={iconButton} title={t('workspace.monitor.manageHosts')} onClick={() => setView('hosts')}>
              <Server01Icon width={14} height={14} />
            </button>
            <button type="button" data-testid="monitor-open-settings" className={iconButton} title={t('workspace.monitor.settings')} onClick={() => setView('settings')}>
              <Settings01Icon width={14} height={14} />
            </button>
          </>
        )}
      </div>

      {view === 'settings' && <MonitorSettings hostId={hostId} onHostChange={setHostId} />}
      {view === 'hosts' && <MonitorHostManager />}
      {view === 'detail' && (
        <div className="space-y-3.5">
          <div className="flex flex-wrap gap-1.5" data-testid="monitor-host-chips">
            {hosts.map((candidate) => {
              const cpu = allMetrics[candidate.id]?.cpu?.percent ?? null
              const active = candidate.id === hostId
              return (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={() => setHostId(candidate.id)}
                  className={`flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] ${active ? 'border-[color:var(--accent)] bg-hover text-primary' : 'border-border text-secondary hover:bg-hover'}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[candidate.status]}`} />
                  {candidate.name}
                  <span className={`tabular-nums ${TONE_TEXT[meterTone(cpu)]}`}>
                    {candidate.status === 'error' ? t('workspace.monitor.status.error') : cpu === null ? '--' : `${cpu}%`}
                  </span>
                </button>
              )
            })}
          </div>
          {host?.status === 'error' && (
            <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger" data-testid="monitor-host-error">
              {host.error ?? t('workspace.monitor.status.error')}
            </div>
          )}
          <ResourceDetails metrics={metrics} history={cpuHistory.slice(-CPU_HISTORY_LENGTH)} title={host?.name} showRefresh={false} />
          <ExtraDetails metrics={metrics} />
          <div className="border-t border-border pt-2 text-[11px] text-muted">
            {t('workspace.resources.refresh')} · {hostId === LOCAL_HOST_ID ? t('workspace.monitor.viaLocal') : `${t('workspace.monitor.via')} · ${host?.target ?? ''}`}
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}
