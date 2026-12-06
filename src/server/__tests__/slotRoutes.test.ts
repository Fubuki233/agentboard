import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { Hono } from 'hono'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { registerSlotRoutes } from '../slotRoutes'
import { createWorkspaceSlotStore } from '../workspaceSlots'
import { createSeatProfileStore } from '../seatProfiles'
import { DEFAULT_SLOT_ID } from '../../shared/slots'
import type { Session } from '../../shared/types'

describe('slot routes', () => {
  let app: Hono
  let db: SQLiteDatabase
  let store: ReturnType<typeof createWorkspaceSlotStore>
  let profileStore: ReturnType<typeof createSeatProfileStore>
  let sessions: Map<string, Session[]>
  let onSlotRemovedCalls: Array<[string, string]>

  const mockSession = (overrides?: Partial<Session>): Session => ({
    id: 'test-session',
    name: 'test',
    tmuxWindow: 'agentboard:0',
    projectPath: '/tmp',
    status: 'working',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'external',
    ...overrides,
  })

  beforeEach(() => {
    app = new Hono()
    db = new SQLiteDatabase(':memory:')
    store = createWorkspaceSlotStore(db)
    profileStore = createSeatProfileStore(db)
    sessions = new Map()
    onSlotRemovedCalls = []

    const resolveSystemUser = (requested: string | undefined) => {
      return requested === 'alice' || requested === 'bob' ? requested : null
    }

    const sessionsForSystemUser = (systemUser: string) => {
      return sessions.get(systemUser) ?? []
    }

    registerSlotRoutes(app, {
      store,
      profileStore,
      resolveSystemUser,
      sessionsForSystemUser,
      onSlotRemoved: (systemUser, slotId) => {
        onSlotRemovedCalls.push([systemUser, slotId])
      },
    })
  })

  afterEach(() => {
    db.close()
  })

  describe('PATCH /api/slots/:slotId/profile', () => {
    const patch = (slotId: string, body: unknown) =>
      app.request(`http://localhost/api/slots/${slotId}/profile`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

    test('updates profile and GET /api/slots shows it', async () => {
      const created = store.create('alice', 'Work')
      if (!created.ok) throw new Error('setup')
      const id = created.slot.id
      const res = await patch(id, { systemUser: 'alice', displayName: 'Ann', emails: ['a@x.co'] })
      expect(res.status).toBe(200)
      const data = (await res.json()) as any
      expect(data.slot.profile.displayName).toBe('Ann')
      expect(data.slot.profile.emails).toEqual(['a@x.co'])

      const list = (await (await app.request('http://localhost/api/slots?systemUser=alice')).json()) as any
      expect(list.slots.find((s: any) => s.id === id).profile.emails).toEqual(['a@x.co'])
    })

    test('400 invalid_profile with field, 404 unknown slot', async () => {
      const created = store.create('alice', 'Work')
      if (!created.ok) throw new Error('setup')
      const bad = await patch(created.slot.id, { systemUser: 'alice', emails: ['a@x.co', 'bad'] })
      expect(bad.status).toBe(400)
      expect(await bad.json()).toMatchObject({ error: 'invalid_profile', field: 'emails' })

      const missing = await patch('nope', { systemUser: 'alice', role: 'dev' })
      expect(missing.status).toBe(404)
      expect(await missing.json()).toMatchObject({ error: 'not_found' })
    })
  })

  describe('GET /api/slots', () => {
    test('returns slots for system user with session counts', async () => {
      // Create slots
      store.create('alice', 'Work')
      store.create('alice', 'Personal')

      // Add sessions
      sessions.set('alice', [
        mockSession({ id: 'session-1', slot: undefined }), // default
        mockSession({ id: 'session-2', slot: 'default' }), // explicit default
        mockSession({ id: 'session-3' }), // no slot → default
      ])

      const res = await app.request('http://localhost/api/slots?systemUser=alice')
      expect(res.status).toBe(200)
      const data = await res.json() as any
      expect(data.slots).toHaveLength(3)
      expect(data.slots[0].id).toBe(DEFAULT_SLOT_ID)
      expect(data.slots[0].sessionCount).toBe(3)
    })

    test('returns 403 for invalid system user', async () => {
      const res = await app.request('http://localhost/api/slots?systemUser=invalid')
      expect(res.status).toBe(403)
    })

    test('returns 403 when system user param is missing', async () => {
      const res = await app.request('http://localhost/api/slots')
      expect(res.status).toBe(403)
    })
  })

  describe('POST /api/slots', () => {
    test('creates a slot and returns 201', async () => {
      const res = await app.request(
        new Request('http://localhost/api/slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Work' }),
        })
      )
      expect(res.status).toBe(201)
      const data = await res.json() as any
      expect(data.slot.name).toBe('Work')
      expect(data.slot.id).toMatch(/^s[0-9a-f]{8}$/)
      expect(data.slot.sessionCount).toBe(0)
    })

    test('returns 400 for invalid name', async () => {
      const res = await app.request(
        new Request('http://localhost/api/slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: null }),
        })
      )
      expect(res.status).toBe(400)
      const data = await res.json() as any
      expect(data.error).toBe('invalid_name')
    })

    test('returns 409 for duplicate name', async () => {
      store.create('alice', 'Work')
      const res = await app.request(
        new Request('http://localhost/api/slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Work' }),
        })
      )
      expect(res.status).toBe(409)
      const data = await res.json() as any
      expect(data.error).toBe('duplicate_name')
    })

    test('returns 409 when reaching max slots limit', async () => {
      for (let i = 0; i < 24; i++) {
        store.create('alice', `Slot ${i}`)
      }
      const res = await app.request(
        new Request('http://localhost/api/slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Over Limit' }),
        })
      )
      expect(res.status).toBe(409)
      const data = await res.json() as any
      expect(data.error).toBe('limit_reached')
    })

    test('returns 403 for invalid system user', async () => {
      const res = await app.request(
        new Request('http://localhost/api/slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'invalid', name: 'Work' }),
        })
      )
      expect(res.status).toBe(403)
    })

    test('returns 400 for non-JSON body', async () => {
      const res = await app.request(
        new Request('http://localhost/api/slots', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: 'not json',
        })
      )
      expect(res.status).toBe(400)
    })
  })

  describe('PATCH /api/slots/:slotId', () => {
    test('renames a slot and returns 200', async () => {
      const createResult = store.create('alice', 'Original')
      if (!createResult.ok) throw new Error('Failed to create slot')
      const slotId = createResult.slot.id

      const res = await app.request(
        new Request(`http://localhost/api/slots/${slotId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Renamed' }),
        })
      )
      expect(res.status).toBe(200)
      const data = await res.json() as any
      expect(data.slot.name).toBe('Renamed')
    })

    test('returns 404 for non-existent slot', async () => {
      const res = await app.request(
        new Request('http://localhost/api/slots/s99999999', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Name' }),
        })
      )
      expect(res.status).toBe(404)
    })

    test('returns 400 for default slot', async () => {
      const res = await app.request(
        new Request(`http://localhost/api/slots/${DEFAULT_SLOT_ID}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Name' }),
        })
      )
      expect(res.status).toBe(400)
      const data = await res.json() as any
      expect(data.error).toBe('default_slot')
    })

    test('returns 409 for duplicate name', async () => {
      const result1 = store.create('alice', 'Slot One')
      const result2 = store.create('alice', 'Slot Two')
      if (!result1.ok || !result2.ok) throw new Error('Failed to create slots')

      const res = await app.request(
        new Request(`http://localhost/api/slots/${result2.slot.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', name: 'Slot One' }),
        })
      )
      expect(res.status).toBe(409)
    })
  })

  describe('DELETE /api/slots/:slotId', () => {
    test('removes a slot and returns 200', async () => {
      const createResult = store.create('alice', 'To Remove')
      if (!createResult.ok) throw new Error('Failed to create slot')
      const slotId = createResult.slot.id

      const res = await app.request(
        `http://localhost/api/slots/${slotId}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(res.status).toBe(200)
      expect(onSlotRemovedCalls).toEqual([[('alice'), slotId]])
    })

    test('calls onSlotRemoved spy after deletion', async () => {
      const createResult = store.create('alice', 'To Remove')
      if (!createResult.ok) throw new Error('Failed to create slot')
      const slotId = createResult.slot.id

      await app.request(
        `http://localhost/api/slots/${slotId}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(onSlotRemovedCalls).toHaveLength(1)
      expect(onSlotRemovedCalls[0]).toEqual(['alice', slotId])
    })

    test('returns 409 slot_in_use when live sessions in slot', async () => {
      const createResult = store.create('alice', 'Active')
      if (!createResult.ok) throw new Error('Failed to create slot')
      const slotId = createResult.slot.id

      // Add a live session tagged with this slot
      sessions.set('alice', [mockSession({ id: 'session-1', slot: slotId })])

      const res = await app.request(
        `http://localhost/api/slots/${slotId}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(res.status).toBe(409)
      const data = await res.json() as any
      expect(data.error).toBe('slot_in_use')
      // onSlotRemoved should NOT be called
      expect(onSlotRemovedCalls).toHaveLength(0)
    })

    test('returns 404 for non-existent slot', async () => {
      const res = await app.request(
        'http://localhost/api/slots/s99999999?systemUser=alice',
        { method: 'DELETE' }
      )
      expect(res.status).toBe(404)
    })

    test('returns 400 for default slot', async () => {
      const res = await app.request(
        `http://localhost/api/slots/${DEFAULT_SLOT_ID}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(res.status).toBe(400)
      const data = await res.json() as any
      expect(data.error).toBe('default_slot')
    })

    test('returns 400 for default slot even when it has live sessions', async () => {
      sessions.set('alice', [mockSession({ id: 'session-1' })])

      const res = await app.request(
        `http://localhost/api/slots/${DEFAULT_SLOT_ID}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(res.status).toBe(400)
    })

    test('returns 403 for invalid system user', async () => {
      const createResult = store.create('alice', 'To Remove')
      if (!createResult.ok) throw new Error('Failed to create slot')
      const slotId = createResult.slot.id

      const res = await app.request(
        `http://localhost/api/slots/${slotId}?systemUser=invalid`,
        { method: 'DELETE' }
      )
      expect(res.status).toBe(403)
    })
  })
})
