import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createSeatProfileStore } from '../seatProfiles'
import { EMPTY_SEAT_PROFILE } from '../../shared/seatProfile'

describe('seatProfiles store (A2)', () => {
  test('get empty, update merges and persists (named and default slot)', () => {
    const db = new Database(':memory:')
    const store = createSeatProfileStore(db)
    for (const slot of ['abc123', 'default']) {
      expect(store.get('alice', slot)).toEqual({ ...EMPTY_SEAT_PROFILE })
      store.update('alice', slot, { displayName: 'Ann', emails: ['a@x.co', 'b@y.io'] })
      const merged = store.update('alice', slot, { role: 'dev' })
      expect(merged.displayName).toBe('Ann')
      expect(merged.role).toBe('dev')
      expect(merged.emails).toEqual(['a@x.co', 'b@y.io'])
      expect(createSeatProfileStore(db).get('alice', slot)).toEqual(merged)
    }
    expect(store.get('bob', 'default').displayName).toBe('')
    db.close()
  })

  test('clearing all fields deletes the row; remove deletes', () => {
    const db = new Database(':memory:')
    const store = createSeatProfileStore(db)
    store.update('alice', 's1', { displayName: 'Ann', emails: ['a@b.co'] })
    store.update('alice', 's1', { displayName: '', emails: [] })
    const count = () =>
      (db.query('SELECT COUNT(*) AS n FROM workspace_slot_profiles').get() as { n: number }).n
    expect(count()).toBe(0)
    expect(store.get('alice', 's1')).toEqual({ ...EMPTY_SEAT_PROFILE })

    store.update('alice', 's2', { role: 'qa' })
    expect(count()).toBe(1)
    store.remove('alice', 's2')
    expect(count()).toBe(0)
    expect(store.get('alice', 's2')).toEqual({ ...EMPTY_SEAT_PROFILE })
    db.close()
  })
})
