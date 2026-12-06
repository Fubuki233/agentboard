// slotRoutes.ts - HTTP API for listing and managing workspace slots.
//
// Slots belong to one Unix system user. Every route resolves the requested
// system user through the same allow-list as the rest of the API, and counts
// live sessions so a slot that still has running work cannot be deleted.
// Each slot also carries the identity profile of the person working in it.
import type { Hono } from 'hono'
import type { Session } from '../shared/types'
import { DEFAULT_SLOT_ID, getSessionSlotId, type WorkspaceSlot } from '../shared/slots'
import { normalizeSeatProfilePatch } from '../shared/seatProfile'
import type { SeatProfileStore } from './seatProfiles'
import type { WorkspaceSlotStore } from './workspaceSlots'

export interface SlotRouteDeps {
  store: WorkspaceSlotStore
  profileStore: SeatProfileStore
  resolveSystemUser: (requested: string | undefined) => string | null
  sessionsForSystemUser: (systemUser: string) => Session[]
  /** Called after a slot is deleted, e.g. to hand its history to the default slot. */
  onSlotRemoved?: (systemUser: string, slotId: string) => void
  /** Called after a slot's profile changes, e.g. to refresh the agents' identity. */
  onProfileChanged?: (systemUser: string, slotId: string) => void
}

const ERROR_STATUS = {
  invalid_name: 400,
  default_slot: 400,
  not_found: 404,
  duplicate_name: 409,
  limit_reached: 409,
} as const

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }) {
  try {
    const body = await c.req.json()
    return body && typeof body === 'object' && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

export function registerSlotRoutes(app: Hono, deps: SlotRouteDeps): void {
  const { store, profileStore, resolveSystemUser, sessionsForSystemUser } = deps

  const liveCounts = (systemUser: string) => {
    const counts = new Map<string, number>()
    for (const session of sessionsForSystemUser(systemUser)) {
      const slot = getSessionSlotId(session)
      counts.set(slot, (counts.get(slot) ?? 0) + 1)
    }
    return counts
  }

  app.get('/api/slots', (c) => {
    const systemUser = resolveSystemUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const counts = liveCounts(systemUser)
    const slots: WorkspaceSlot[] = store.list(systemUser).map((slot) => ({
      ...slot,
      sessionCount: counts.get(slot.id) ?? 0,
      profile: profileStore.get(systemUser, slot.id),
    }))
    return c.json({ slots })
  })

  app.post('/api/slots', async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'Invalid request body.' }, 400)
    const systemUser = resolveSystemUser(
      typeof body.systemUser === 'string' ? body.systemUser : undefined
    )
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = store.create(systemUser, body.name)
    if (!result.ok) return c.json({ error: result.error }, ERROR_STATUS[result.error])
    return c.json({
      slot: { ...result.slot, sessionCount: 0, profile: profileStore.get(systemUser, result.slot.id) },
    }, 201)
  })

  app.patch('/api/slots/:slotId', async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'Invalid request body.' }, 400)
    const systemUser = resolveSystemUser(
      typeof body.systemUser === 'string' ? body.systemUser : undefined
    )
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const slotId = c.req.param('slotId')
    const result = store.rename(systemUser, slotId, body.name)
    if (!result.ok) return c.json({ error: result.error }, ERROR_STATUS[result.error])
    const sessionCount = liveCounts(systemUser).get(slotId) ?? 0
    const profile = profileStore.get(systemUser, slotId)
    return c.json({ slot: { ...result.slot, sessionCount, profile } })
  })

  app.patch('/api/slots/:slotId/profile', async (c) => {
    const body = await readJsonBody(c)
    if (!body) return c.json({ error: 'Invalid request body.' }, 400)
    const systemUser = resolveSystemUser(
      typeof body.systemUser === 'string' ? body.systemUser : undefined
    )
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const slotId = c.req.param('slotId')
    const slot = store.list(systemUser).find((item) => item.id === slotId)
    if (!slot) return c.json({ error: 'not_found' }, 404)
    const parsed = normalizeSeatProfilePatch(body)
    if (!parsed.ok) return c.json({ error: 'invalid_profile', field: parsed.field }, 400)
    const profile = profileStore.update(systemUser, slotId, parsed.patch)
    deps.onProfileChanged?.(systemUser, slotId)
    const sessionCount = liveCounts(systemUser).get(slotId) ?? 0
    return c.json({ slot: { ...slot, sessionCount, profile } })
  })

  app.delete('/api/slots/:slotId', (c) => {
    const systemUser = resolveSystemUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const slotId = c.req.param('slotId')
    if (
      slotId !== DEFAULT_SLOT_ID &&
      store.has(systemUser, slotId) &&
      (liveCounts(systemUser).get(slotId) ?? 0) > 0
    ) {
      return c.json({ error: 'slot_in_use' }, 409)
    }
    const result = store.remove(systemUser, slotId)
    if (!result.ok) return c.json({ error: result.error }, ERROR_STATUS[result.error])
    profileStore.remove(systemUser, slotId)
    deps.onSlotRemoved?.(systemUser, slotId)
    return c.json({ ok: true })
  })
}
