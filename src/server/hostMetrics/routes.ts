/**
 * routes.ts - HTTP API for the monitor host list: list, add, remove and a
 * one-off SSH probe the add form uses before saving.
 */
import type { Hono } from 'hono'
import type { MonitorHostState } from '../../shared/types'
import { spawnCapture } from '../spawnCapture'
import { LOCAL_HOST_ID, validateHostInput, type MonitorHostStore } from './hostStore'

const PROBE_TIMEOUT_MS = 12_000
const PROBE_COMMAND = 'uname -srm; nproc 2>/dev/null || getconf _NPROCESSORS_ONLN; nvidia-smi -L 2>/dev/null || true'

export interface ProbeResult {
  ok: boolean
  latencyMs?: number
  os?: string
  cores?: number
  gpus?: string[]
  error?: string
}

export interface MonitorRouteDeps {
  store: MonitorHostStore
  states: () => MonitorHostState[]
  /** Called after the host list changed. */
  onChange: () => void
  probe: (target: string, port: number) => Promise<ProbeResult>
}

export function createSshProbe(sshOptions: string[] = []) {
  return async (target: string, port: number): Promise<ProbeResult> => {
    const started = performance.now()
    const result = await spawnCapture(
      ['ssh', ...sshOptions, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-p', String(port), '--', target, PROBE_COMMAND],
      { timeoutMs: PROBE_TIMEOUT_MS }
    )
    const latencyMs = Math.round(performance.now() - started)
    if (result.timedOut) return { ok: false, error: 'Timed out' }
    if (result.exitCode !== 0) {
      const line = result.stderr.trim().split('\n').filter(Boolean).pop()
      return { ok: false, error: line || `ssh exited with code ${result.exitCode}` }
    }
    const [os = '', cores = '', ...gpuLines] = result.stdout.trim().split('\n')
    return {
      ok: true,
      latencyMs,
      os: os.trim(),
      cores: Number.parseInt(cores, 10) || undefined,
      gpus: gpuLines.map((line) => line.replace(/\s*\(UUID:.*\)$/, '').trim()).filter(Boolean),
    }
  }
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

export function registerMonitorHostRoutes(app: Hono, deps: MonitorRouteDeps): void {
  app.get('/api/monitor-hosts', (c) => c.json({ hosts: deps.states() }))

  app.post('/api/monitor-hosts/test', async (c) => {
    const parsed = validateHostInput(await readJson(c))
    if (!parsed.ok) return c.json({ error: parsed.error }, 400)
    return c.json(await deps.probe(parsed.value.target, parsed.value.port))
  })

  app.post('/api/monitor-hosts', async (c) => {
    const parsed = validateHostInput(await readJson(c))
    if (!parsed.ok) return c.json({ error: parsed.error }, 400)
    try {
      const host = deps.store.add(parsed.value)
      deps.onChange()
      return c.json({ host }, 201)
    } catch (error) {
      if (error instanceof Error && error.message === 'duplicate') {
        return c.json({ error: 'This host is already monitored' }, 409)
      }
      throw error
    }
  })

  app.delete('/api/monitor-hosts/:id', (c) => {
    const id = c.req.param('id')
    const host = deps.store.list().find((candidate) => candidate.id === id)
    if (!host) return c.json({ error: 'Unknown host' }, 404)
    if (host.id === LOCAL_HOST_ID || host.source !== 'manual') {
      return c.json({ error: 'Only hosts added here can be removed' }, 400)
    }
    deps.store.remove(id)
    deps.onChange()
    return c.json({ ok: true })
  })
}
