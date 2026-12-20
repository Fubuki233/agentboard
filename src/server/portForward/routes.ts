/**
 * routes.ts - Authenticated Hono API routes for managing local port forwards
 * and issuing one-time preview tickets.
 */
import type { Hono } from 'hono'
import { isValidPort, type PortForwardConfig, type PortProtocol } from '../../shared/portForward'
import type { AuthIdentity } from '../auth'
import { extractRequestHost, resolveRequestProtocol, type PortForwardProxy } from './proxy'
import type { PortScannerHub } from './scanner'
import { validatePortRuleInput, type PortForwardStore } from './store'

export interface PortForwardRouteDeps {
  store: PortForwardStore
  scanner: PortScannerHub
  proxy: PortForwardProxy
  config: PortForwardConfig
  authenticate: (req: Request) => AuthIdentity
  tlsEnabled: boolean
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

export function registerPortForwardRoutes(app: Hono, deps: PortForwardRouteDeps): void {
  app.get('/api/ports', async (c) => {
    const refresh = c.req.query('refresh') === '1'
    const ports = refresh ? await deps.scanner.scanNow() : deps.scanner.entries()
    return c.json({ ports, config: deps.config })
  })

  app.post('/api/ports', async (c) => {
    const body = await readJson(c)
    const parsed = validatePortRuleInput(body, deps.config.selfPort)
    if (!parsed.ok) return c.json({ error: parsed.error }, 400)
    try {
      deps.store.upsert(parsed.value)
    } catch (error) {
      if (error instanceof Error && error.message === 'limit_reached') {
        return c.json({ error: 'Port forwarding rule limit reached' }, 409)
      }
      throw error
    }
    const entries = deps.scanner.refreshRules()
    const portEntry = entries.find((item) => item.port === parsed.value.port)
    return c.json({ port: portEntry, ports: entries }, 201)
  })

  app.patch('/api/ports/:port', async (c) => {
    const port = Number(c.req.param('port'))
    if (!isValidPort(port) || port === deps.config.selfPort) {
      return c.json({ error: 'Invalid port' }, 400)
    }
    const existing = deps.store.get(port)
    const body = (await readJson(c)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Request body must be an object' }, 400)
    }
    const merged = {
      port,
      label: body.label !== undefined ? body.label : (existing?.label ?? ''),
      protocol: body.protocol !== undefined ? body.protocol : (existing?.protocol ?? 'http'),
      rewriteHost: body.rewriteHost !== undefined ? body.rewriteHost : (existing?.rewriteHost ?? true),
      visibility: body.visibility !== undefined ? body.visibility : (existing?.visibility ?? 'private'),
      path: body.path !== undefined ? body.path : existing?.path,
    }
    const parsed = validatePortRuleInput(merged, deps.config.selfPort)
    if (!parsed.ok) return c.json({ error: parsed.error }, 400)
    deps.store.upsert(parsed.value)
    const entries = deps.scanner.refreshRules()
    const portEntry = entries.find((item) => item.port === port)
    return c.json({ port: portEntry, ports: entries })
  })

  app.delete('/api/ports/:port', (c) => {
    const port = Number(c.req.param('port'))
    if (!isValidPort(port)) return c.json({ error: 'Invalid port' }, 400)
    const removedManual = deps.store.remove(port)
    const dismissedAuto = deps.scanner.dismissAutoForward(port)
    if (!removedManual && !dismissedAuto) return c.json({ error: 'Port rule not found' }, 404)
    const entries = deps.scanner.refreshRules()
    return c.json({ ok: true, ports: entries })
  })

  app.post('/api/ports/:port/ticket', async (c) => {
    const port = Number(c.req.param('port'))
    if (!isValidPort(port) || port === deps.config.selfPort) {
      return c.json({ error: 'Invalid port' }, 400)
    }
    const body = (await readJson(c)) as {
      nextPath?: unknown
      protocol?: unknown
      autoForward?: unknown
    } | null

    const nextPath = typeof body?.nextPath === 'string' ? body.nextPath : '/'
    const protocolOverride: PortProtocol | undefined =
      body?.protocol === 'http' || body?.protocol === 'https' ? body.protocol : undefined

    if (body?.autoForward === true && !deps.store.get(port)) {
      try {
        deps.store.upsert({
          port,
          label: '',
          protocol: protocolOverride ?? 'http',
          rewriteHost: true,
        })
        deps.scanner.refreshRules()
      } catch {
        // Best-effort auto-pin; ticket issuance still succeeds.
      }
    }

    const identity = deps.authenticate(c.req.raw)
    const requestHost = extractRequestHost(c.req.raw)
    const requestProtocol = resolveRequestProtocol(c.req.raw, deps.tlsEnabled)

    const ticket = deps.proxy.issueTicket({
      port,
      authSessionId: identity.sessionId,
      requestHost,
      requestProtocol,
      nextPath,
      protocolOverride,
    })
    return c.json(ticket)
  })
}
