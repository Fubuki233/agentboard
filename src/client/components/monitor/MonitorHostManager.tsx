/**
 * MonitorHostManager.tsx - Lists monitored hosts and adds or removes SSH hosts.
 * The add form can probe the target first; the list itself updates from the
 * server's monitor-hosts broadcast.
 */
import { useState, type FormEvent } from 'react'
import { Trash01Icon } from '@untitledui-icons/react/line'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import { monitorApi, type ProbeResult } from '../../lib/monitorHosts'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { STATUS_DOT } from './monitorStyles'

const inputClass = 'h-[44px] w-full rounded-[6px] border border-border bg-base px-[12px] text-[14px] text-primary placeholder:text-muted focus:border-[color:var(--accent)] focus:outline-none md:h-auto md:px-[8px] md:py-[4px] md:text-[12px]'
const buttonClass = 'h-[44px] rounded-[6px] px-[16px] disabled:opacity-40 md:h-auto md:px-[10px] md:py-[4px]'

export default function MonitorHostManager() {
  const { t } = useAppTranslation()
  const hosts = useHostMetricsStore((state) => state.hosts)
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [port, setPort] = useState('22')
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [probe, setProbe] = useState<ProbeResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const draft = () => ({ name: name.trim() || undefined, target: target.trim(), port })

  const run = async (kind: 'test' | 'save', action: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(null)
    }
  }

  const test = () => run('test', async () => setProbe(await monitorApi.test(draft())))
  const save = (event: FormEvent) => {
    event.preventDefault()
    void run('save', async () => {
      await monitorApi.add(draft())
      setName('')
      setTarget('')
      setPort('22')
      setProbe(null)
    })
  }
  const remove = (id: string) => run('save', async () => { await monitorApi.remove(id) })

  return (
    <div className="space-y-[12px] text-[14px] md:text-[12px]">
      <div className="divide-y divide-border rounded-[8px] border border-border" data-testid="monitor-host-list">
        {hosts.map((host) => (
          <div key={host.id} className="flex min-h-[52px] items-center gap-[8px] px-[12px] py-[8px] md:min-h-0 md:px-[10px]">
            <span className={`h-[6px] w-[6px] shrink-0 rounded-full ${STATUS_DOT[host.status]}`} title={t(`workspace.monitor.status.${host.status}`)} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-primary">{host.name}</div>
              <div className="truncate text-[12px] text-muted md:text-[10.5px]">
                {host.source === 'local' ? t('workspace.monitor.source.local') : `${host.target}${host.port !== 22 ? `:${host.port}` : ''}`}
              </div>
              {host.status === 'error' && host.error && <div className="break-words text-[12px] text-danger md:text-[10.5px]">{host.error}</div>}
            </div>
            <span className="shrink-0 rounded-[4px] border border-border px-[6px] text-[11px] text-muted md:text-[10px]">{t(`workspace.monitor.source.${host.source}`)}</span>
            {host.source === 'manual' && (
              <button type="button" className="flex size-[44px] shrink-0 items-center justify-center rounded-[4px] text-muted hover:bg-hover hover:text-danger md:size-auto md:p-[4px]" aria-label={t('workspace.monitor.remove')} onClick={() => void remove(host.id)}>
                <Trash01Icon className="size-[18px] md:size-[13px]" />
              </button>
            )}
          </div>
        ))}
      </div>

      <form onSubmit={save} className="space-y-[8px] rounded-[8px] border border-dashed border-border p-[10px]" data-testid="monitor-add-host">
        <div className="font-medium text-primary">{t('workspace.monitor.addHost')}</div>
        <input className={inputClass} value={target} onChange={(event) => setTarget(event.target.value)} placeholder="user@192.168.1.10" aria-label={t('workspace.monitor.target')} />
        <div className="flex gap-[8px]">
          <input className={inputClass} value={name} onChange={(event) => setName(event.target.value)} placeholder={t('workspace.monitor.name')} aria-label={t('workspace.monitor.name')} />
          <input className={`${inputClass} w-[80px]`} value={port} onChange={(event) => setPort(event.target.value)} inputMode="numeric" aria-label={t('workspace.monitor.port')} />
        </div>
        <div className="text-[12px] text-muted md:text-[10.5px]">{t('workspace.monitor.targetHint')}</div>
        {probe && (
          <div className={probe.ok ? 'text-[color:var(--waiting)]' : 'text-danger'} data-testid="monitor-probe-result">
            {probe.ok
              ? `${t('workspace.monitor.testOk', { os: probe.os ?? '', cores: probe.cores ?? '?', latency: probe.latencyMs ?? '?' })}${probe.gpus?.length ? `, ${probe.gpus.join(', ')}` : ''}`
              : probe.error}
          </div>
        )}
        {error && <div className="text-danger">{error}</div>}
        <div className="flex justify-end gap-[8px]">
          <button type="button" disabled={!target.trim() || busy !== null} onClick={() => void test()} className={`${buttonClass} border border-border text-primary hover:bg-hover`}>
            {busy === 'test' ? t('workspace.monitor.testing') : t('workspace.monitor.test')}
          </button>
          <button type="submit" disabled={!target.trim() || busy !== null} className={`${buttonClass} bg-accent font-medium text-[color:var(--accent-foreground)]`}>
            {t('workspace.monitor.save')}
          </button>
        </div>
      </form>
    </div>
  )
}
