import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { MonitorHostState } from '../../shared/types'
import { createMonitorHostStore } from '../hostMetrics/hostStore'
import { registerMonitorHostRoutes, type ProbeResult } from '../hostMetrics/routes'

// Deps follow MonitorRouteDeps in src/server/hostMetrics/routes.ts.

function fakeSettings() {
  const values = new Map<string, string>()
  return {
    getAppSetting: (key: string) => values.get(key) ?? null,
    setAppSetting: (key: string, value: string) => {
      values.set(key, value)
    },
  }
}

interface ProbeCall {
  target: string
  port: number
}

function makeDeps(options: { probeResult?: ProbeResult } = {}) {
  const settings = fakeSettings()
  const store = createMonitorHostStore({ ...settings, envHosts: ['zyh@10.0.0.1'], localName: 'this-box' })
  const probeCalls: ProbeCall[] = []
  let changes = 0
  const probe = async (target: string, port: number): Promise<ProbeResult> => {
    probeCalls.push({ target, port })
    return options.probeResult ?? { ok: true, latencyMs: 12, os: 'Ubuntu 24.04', cores: 8, gpus: ['RTX 3080'] }
  }
  const hubStates: MonitorHostState[] = [
    { id: 'local', name: 'this-box', target: 'localhost', port: 0, source: 'local', status: 'ok', lastSampleAt: 1 },
  ]
  const onChange = () => {
    changes += 1
  }
  return { store, states: () => hubStates, onChange, probe, probeCalls, hubStates, changes: () => changes }
}

function makeApp(deps: ReturnType<typeof makeDeps>) {
  const app = new Hono()
  registerMonitorHostRoutes(app, {
    store: deps.store,
    states: deps.states,
    onChange: deps.onChange,
    probe: deps.probe,
  })
  return app
}

function json(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }
}

describe('GET /api/monitor-hosts', () => {
  test('returns the hub states under hosts', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request('/api/monitor-hosts')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { hosts: MonitorHostState[] }
    expect(body.hosts).toEqual(deps.hubStates)
  })
})

describe('POST /api/monitor-hosts', () => {
  test('creates a manual host and returns 201 with { host }', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request('/api/monitor-hosts', json({ target: 'zyh@192.168.100.121' }))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { host: { id: string; port: number; source: string } }
    expect(body.host).toMatchObject({
      id: 'ssh:zyh@192.168.100.121:22',
      port: 22,
      source: 'manual',
    })
    expect(deps.store.list().map((h) => h.id)).toContain('ssh:zyh@192.168.100.121:22')
    expect(deps.changes()).toBe(1)
  })

  test('accepts an explicit name and port', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request(
      '/api/monitor-hosts',
      json({ name: 'gpu', target: 'zyh@192.168.100.121', port: 2222 })
    )
    expect(res.status).toBe(201)
    const body = (await res.json()) as { host: { name: string; port: number } }
    expect(body.host).toMatchObject({ name: 'gpu', port: 2222 })
  })

  test('returns 400 with an error for an invalid target', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request('/api/monitor-hosts', json({ target: '-oProxyCommand=x' }))
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: unknown }
    expect(typeof body.error).toBe('string')
  })

  test('returns 400 for an invalid port', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request('/api/monitor-hosts', json({ target: 'zyh@host1', port: 70000 }))
    expect(res.status).toBe(400)
  })

  test('returns 409 for a duplicate host', async () => {
    const deps = makeDeps()
    const app = makeApp(deps)
    await app.request('/api/monitor-hosts', json({ target: 'zyh@192.168.100.121' }))
    const res = await app.request('/api/monitor-hosts', json({ target: 'zyh@192.168.100.121' }))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: expect.any(String) })
  })
})

describe('DELETE /api/monitor-hosts/:id', () => {
  test('removes a manual host and returns { ok: true }', async () => {
    const deps = makeDeps()
    const app = makeApp(deps)
    await app.request('/api/monitor-hosts', json({ target: 'zyh@192.168.100.121' }))
    const res = await app.request('/api/monitor-hosts/ssh:zyh@192.168.100.121:22', { method: 'DELETE' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(deps.store.list().map((h) => h.id)).not.toContain('ssh:zyh@192.168.100.121:22')
    expect(deps.changes()).toBe(2)
  })

  test('returns 400 for the local host', async () => {
    const res = await makeApp(makeDeps()).request('/api/monitor-hosts/local', { method: 'DELETE' })
    expect(res.status).toBe(400)
  })

  test('returns 400 for an env host', async () => {
    const res = await makeApp(makeDeps()).request('/api/monitor-hosts/env:zyh@10.0.0.1', { method: 'DELETE' })
    expect(res.status).toBe(400)
  })

  test('returns 404 for an unknown host', async () => {
    const res = await makeApp(makeDeps()).request('/api/monitor-hosts/ssh:nobody@nowhere:22', { method: 'DELETE' })
    expect(res.status).toBe(404)
  })
})

describe('POST /api/monitor-hosts/test', () => {
  test('returns the probe result with 200', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request('/api/monitor-hosts/test', json({ target: 'zyh@192.168.100.121', port: 22 }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, latencyMs: 12, os: 'Ubuntu 24.04', cores: 8, gpus: ['RTX 3080'] })
    expect(deps.probeCalls).toHaveLength(1)
    expect(deps.probeCalls[0]).toEqual({ target: 'zyh@192.168.100.121', port: 22 })
  })

  test('rejects an invalid target with 400 and never probes', async () => {
    const deps = makeDeps()
    const res = await makeApp(deps).request('/api/monitor-hosts/test', json({ target: '-oProxyCommand=x' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: expect.any(String) })
    expect(deps.probeCalls).toHaveLength(0)
  })

  test('passes a failed probe through as ok false with an error', async () => {
    const deps = makeDeps({ probeResult: { ok: false, error: 'Permission denied (publickey)' } })
    const res = await makeApp(deps).request('/api/monitor-hosts/test', json({ target: 'zyh@192.168.100.121' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: false, error: 'Permission denied (publickey)' })
  })
})
