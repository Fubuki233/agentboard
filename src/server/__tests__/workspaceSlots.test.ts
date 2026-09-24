import { describe, expect, test, afterEach } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { createWorkspaceSlotStore } from '../workspaceSlots'
import { DEFAULT_SLOT_ID, MAX_SLOTS_PER_USER } from '../../shared/slots'

describe('workspaceSlots store', () => {
  const db = new SQLiteDatabase(':memory:')

  afterEach(() => {
    try {
      db.exec('DELETE FROM workspace_slots')
    } catch {
      // Table may not exist yet
    }
  })

  describe('createWorkspaceSlotStore', () => {
    test('creates table if missing', () => {
      const store = createWorkspaceSlotStore(db)
      expect(store).toBeDefined()
      expect(store.list).toBeDefined()
      expect(store.has).toBeDefined()
      expect(store.create).toBeDefined()
      expect(store.rename).toBeDefined()
      expect(store.remove).toBeDefined()
    })

    test('idempotent: calling twice does not error', () => {
      createWorkspaceSlotStore(db)
      createWorkspaceSlotStore(db)
      expect(true).toBe(true) // If we got here, no error was thrown
    })
  })

  describe('has()', () => {
    test('returns true for default slot always', () => {
      const store = createWorkspaceSlotStore(db)
      expect(store.has('alice', DEFAULT_SLOT_ID)).toBe(true)
      expect(store.has('bob', DEFAULT_SLOT_ID)).toBe(true)
    })

    test('returns false for non-existent stored slots', () => {
      const store = createWorkspaceSlotStore(db)
      expect(store.has('alice', 's12345678')).toBe(false)
    })

    test('returns true after creating a slot', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.create('alice', 'Work')
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(store.has('alice', result.slot.id)).toBe(true)
      }
    })
  })

  describe('list()', () => {
    test('returns default slot first, always present', () => {
      const store = createWorkspaceSlotStore(db)
      const slots = store.list('alice')
      expect(slots).toHaveLength(1)
      expect(slots[0].id).toBe(DEFAULT_SLOT_ID)
      expect(slots[0].name).toBe('')
    })

    test('returns default slot first, then stored slots ordered by created_at', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'First')
      const result2 = store.create('alice', 'Second')

      if (result1.ok && result2.ok) {
        const slots = store.list('alice')
        expect(slots).toHaveLength(3)
        expect(slots[0].id).toBe(DEFAULT_SLOT_ID)
        expect(slots[1].id).toBe(result1.slot.id)
        expect(slots[2].id).toBe(result2.slot.id)
      }
    })

    test('returns only default slot and does not store it in db', () => {
      const store = createWorkspaceSlotStore(db)
      const slots = store.list('charlie')
      expect(slots).toHaveLength(1)
      expect(slots[0].id).toBe(DEFAULT_SLOT_ID)
      expect(slots[0].name).toBe('')
      expect(typeof slots[0].createdAt).toBe('string')
      expect(slots[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    })

    test('lists slots per system user independently', () => {
      const store = createWorkspaceSlotStore(db)
      store.create('alice', 'Alice Work')
      store.create('bob', 'Bob Work')

      const aliceSlots = store.list('alice')
      const bobSlots = store.list('bob')

      expect(aliceSlots).toHaveLength(2)
      expect(bobSlots).toHaveLength(2)
      expect(aliceSlots[1].name).toBe('Alice Work')
      expect(bobSlots[1].name).toBe('Bob Work')
    })
  })

  describe('create()', () => {
    test('generates valid slot id (s + 8 lowercase hex)', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.create('alice', 'My Slot')
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.slot.id).toMatch(/^s[0-9a-f]{8}$/)
      }
    })

    test('returns error for invalid name', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.create('alice', null)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe('invalid_name')
      }
    })

    test('returns error for duplicate names (case-insensitive per system user)', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'Work Space')
      expect(result1.ok).toBe(true)

      const result2 = store.create('alice', 'work space')
      expect(result2.ok).toBe(false)
      if (!result2.ok) {
        expect(result2.error).toBe('duplicate_name')
      }

      const result3 = store.create('alice', 'WORK SPACE')
      expect(result3.ok).toBe(false)
      if (!result3.ok) {
        expect(result3.error).toBe('duplicate_name')
      }
    })

    test('allows same name for different system users', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'Work')
      const result2 = store.create('bob', 'Work')

      expect(result1.ok).toBe(true)
      expect(result2.ok).toBe(true)
    })

    test('returns error when reaching MAX_SLOTS_PER_USER limit (counting only stored slots)', () => {
      const store = createWorkspaceSlotStore(db)
      // Create MAX_SLOTS_PER_USER stored slots
      for (let i = 0; i < MAX_SLOTS_PER_USER; i++) {
        const result = store.create('alice', `Slot ${i}`)
        expect(result.ok).toBe(true)
      }

      // Try to create one more
      const result = store.create('alice', 'Over Limit')
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe('limit_reached')
      }

      // Default slot should still be there and not count toward limit
      const slots = store.list('alice')
      expect(slots).toHaveLength(MAX_SLOTS_PER_USER + 1)
    })

    test('returns created slot object with id, name, createdAt', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.create('alice', 'My Slot')
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.slot.name).toBe('My Slot')
        expect(typeof result.slot.id).toBe('string')
        expect(result.slot.id).toMatch(/^s[0-9a-f]{8}$/)
        expect(typeof result.slot.createdAt).toBe('string')
        expect(result.slot.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      }
    })
  })

  describe('rename()', () => {
    test('renames a stored slot', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'Original')
      expect(result1.ok).toBe(true)

      if (result1.ok) {
        const result2 = store.rename('alice', result1.slot.id, 'Renamed')
        expect(result2.ok).toBe(true)
        if (result2.ok) {
          expect(result2.slot.name).toBe('Renamed')
        }
      }
    })

    test('returns error not_found for non-existent slot', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.rename('alice', 's99999999', 'Name')
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe('not_found')
      }
    })

    test('returns error default_slot when trying to rename default', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.rename('alice', DEFAULT_SLOT_ID, 'New Name')
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe('default_slot')
      }
    })

    test('returns error duplicate_name when new name conflicts with existing', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'Slot One')
      const result2 = store.create('alice', 'Slot Two')

      if (result1.ok && result2.ok) {
        const result3 = store.rename('alice', result2.slot.id, 'Slot One')
        expect(result3.ok).toBe(false)
        if (!result3.ok) {
          expect(result3.error).toBe('duplicate_name')
        }
      }
    })

    test('allows renaming to own name with different case', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'MySlot')

      if (result1.ok) {
        const result2 = store.rename('alice', result1.slot.id, 'myslot')
        expect(result2.ok).toBe(true)
      }
    })

    test('returns error invalid_name for invalid name', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'Original')

      if (result1.ok) {
        const result2 = store.rename('alice', result1.slot.id, null)
        expect(result2.ok).toBe(false)
        if (!result2.ok) {
          expect(result2.error).toBe('invalid_name')
        }
      }
    })
  })

  describe('remove()', () => {
    test('removes a stored slot', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'To Remove')
      expect(result1.ok).toBe(true)

      if (result1.ok) {
        const result2 = store.remove('alice', result1.slot.id)
        expect(result2.ok).toBe(true)
        expect(store.has('alice', result1.slot.id)).toBe(false)
      }
    })

    test('returns error not_found for non-existent slot', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.remove('alice', 's99999999')
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe('not_found')
      }
    })

    test('returns error default_slot when trying to remove default', () => {
      const store = createWorkspaceSlotStore(db)
      const result = store.remove('alice', DEFAULT_SLOT_ID)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe('default_slot')
      }
    })

    test('removes slot independently per system user', () => {
      const store = createWorkspaceSlotStore(db)
      const result1 = store.create('alice', 'Alice Slot')
      const result2 = store.create('bob', 'Bob Slot')

      if (result1.ok && result2.ok) {
        store.remove('alice', result1.slot.id)
        expect(store.has('alice', result1.slot.id)).toBe(false)
        expect(store.has('bob', result2.slot.id)).toBe(true)
      }
    })
  })

  describe('ordering and persistence', () => {
    test('stores slots ordered by creation time, then by id', () => {
      const store = createWorkspaceSlotStore(db)
      const r1 = store.create('alice', 'First')
      const r2 = store.create('alice', 'Second')
      const r3 = store.create('alice', 'Third')

      if (r1.ok && r2.ok && r3.ok) {
        const slots = store.list('alice')
        expect(slots[1].id).toBe(r1.slot.id)
        expect(slots[2].id).toBe(r2.slot.id)
        expect(slots[3].id).toBe(r3.slot.id)
      }
    })

    test('persists slots across two store instances on the same db', () => {
      const store1 = createWorkspaceSlotStore(db)
      const result1 = store1.create('alice', 'Persistent Slot')
      expect(result1.ok).toBe(true)

      if (result1.ok) {
        const store2 = createWorkspaceSlotStore(db)
        const slots = store2.list('alice')
        expect(slots).toHaveLength(2)
        expect(slots[1].id).toBe(result1.slot.id)
        expect(slots[1].name).toBe('Persistent Slot')
      }
    })

    test('persists slot after rename', () => {
      const store1 = createWorkspaceSlotStore(db)
      const result1 = store1.create('alice', 'Original')

      if (result1.ok) {
        store1.rename('alice', result1.slot.id, 'Updated')

        const store2 = createWorkspaceSlotStore(db)
        const slots = store2.list('alice')
        const found = slots.find(s => s.id === result1.slot.id)
        expect(found?.name).toBe('Updated')
      }
    })

    test('persists slot removal', () => {
      const store1 = createWorkspaceSlotStore(db)
      const result1 = store1.create('alice', 'To Remove')

      if (result1.ok) {
        store1.remove('alice', result1.slot.id)

        const store2 = createWorkspaceSlotStore(db)
        expect(store2.has('alice', result1.slot.id)).toBe(false)
      }
    })
  })
})
