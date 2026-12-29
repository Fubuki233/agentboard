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

const inputClass = 'w-full rounded-[6px] border border-border bg-base px-[8px] py-[4px] text-[12px] text-primary placeholder:text-muted focus:border-[color:var(--accent)] focus:outline-none'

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
    <div className="space-y-[12px] text-[12px]">
      <div className="divide-y divide-border rounded-[8px] border border-border" data-testid="monitor-host-list">
        {hosts.map((host) => (
          <div key={host.id} className="flex items-center gap-[8px] px-[10px] py-[8px]">
            <span className={`h-[6px] w-[6px] shrink-0 rounded-full ${STATUS_DOT[host.status]}`} title={t(`workspace.monitor.status.${host.status}`)} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-primary">{host.name}</div>
              <div className="truncate text-[10.5px] text-muted">
                {host.source === 'local' ? t('workspace.monitor.source.local') : `${host.target}${host.port !== 22 ? `:${host.port}` : ''}`}
              </div>
              {host.status === 'error' && host.error && <div className="break-words text-[10.5px] text-danger">{host.error}</div>}
            </div>
            <span className="shrink-0 rounded-[4px] border border-border px-[6px] text-[10px] text-muted">{t(`workspace.monitor.source.${host.source}`)}</span>
            {host.source === 'manual' && (
              <button type="button" className="shrink-0 rounded-[4px] p-[4px] text-muted hover:bg-hover hover:text-danger" aria-label={t('workspace.monitor.remove')} onClick={() => void remove(host.id)}>
                <Trash01Icon width={13} height={13} />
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
        <div className="text-[10.5px] text-muted">{t('workspace.monitor.targetHint')}</div>
        {probe && (
          <div className={probe.ok ? 'text-[color:var(--waiting)]' : 'text-danger'} data-testid="monitor-probe-result">
            {probe.ok
              ? `${t('workspace.monitor.testOk', { os: probe.os ?? '', cores: probe.cores ?? '?', latency: probe.latencyMs ?? '?' })}${probe.gpus?.length ? `, ${probe.gpus.join(', ')}` : ''}`
              : probe.error}
          </div>
        )}
        {error && <div className="text-danger">{error}</div>}
        <div className="flex justify-end gap-[8px]">
          <button type="button" disabled={!target.trim() || busy !== null} onClick={() => void test()} className="rounded-[6px] border border-border px-[10px] py-[4px] text-primary hover:bg-hover disabled:opacity-40">
            {busy === 'test' ? t('workspace.monitor.testing') : t('workspace.monitor.test')}
          </button>
          <button type="submit" disabled={!target.trim() || busy !== null} className="rounded-[6px] bg-accent px-[10px] py-[4px] font-medium text-[color:var(--accent-foreground)] disabled:opacity-40">
            {t('workspace.monitor.save')}
          </button>
        </div>
      </form>
    </div>
  )
}
