import { afterEach, describe, expect, test } from 'bun:test'
import {
  getSelectedSlot,
  setSelectedSlot,
  clearSelectedSlot,
  updateSlotProfile,
  SlotRequestError,
} from '../lib/workspaceSlot'

const globalAny = globalThis as any
const originalSessionStorage = globalAny.sessionStorage

const STORAGE_KEY = 'agentboard-workspace-slot'

afterEach(() => {
  if (originalSessionStorage === undefined) {
    delete globalAny.sessionStorage
  } else {
    globalAny.sessionStorage = originalSessionStorage
  }
})

function createSessionStorage() {
  const store = new Map<string, string>()
  return {
    store,
    storage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
    } as Storage,
  }
}

describe('workspace slot storage', () => {
  describe('getSelectedSlot()', () => {
    test('returns null when sessionStorage is unavailable', () => {
      delete globalAny.sessionStorage
      const result = getSelectedSlot()
      expect(result).toBeNull()
    })

    test('returns null when no slot is stored', () => {
      const { storage } = createSessionStorage()
      globalAny.sessionStorage = storage

      const result = getSelectedSlot()
      expect(result).toBeNull()
    })

    test('returns stored valid slot id', () => {
      const { storage } = createSessionStorage()
      storage.setItem(STORAGE_KEY, 's12345678')
      globalAny.sessionStorage = storage

      const result = getSelectedSlot()
      expect(result).toBe('s12345678')
    })

    test('returns null for invalid stored slot id', () => {
      const { storage } = createSessionStorage()
      storage.setItem(STORAGE_KEY, 'INVALID')
      globalAny.sessionStorage = storage

      const result = getSelectedSlot()
      expect(result).toBeNull()
    })

    test('returns null when stored value has invalid format', () => {
      const { storage } = createSessionStorage()
      storage.setItem(STORAGE_KEY, 'slot with spaces')
      globalAny.sessionStorage = storage

      const result = getSelectedSlot()
      expect(result).toBeNull()
    })

    test('does not throw when sessionStorage.getItem throws', () => {
      globalAny.sessionStorage = {
        getItem: () => {
          throw new Error('read-failed')
        },
      } as unknown as Storage

      expect(() => {
        getSelectedSlot()
      }).not.toThrow()
    })

    test('returns null gracefully when sessionStorage.getItem throws', () => {
      globalAny.sessionStorage = {
        getItem: () => {
          throw new Error('read-failed')
        },
      } as unknown as Storage

      const result = getSelectedSlot()
      expect(result).toBeNull()
    })

    test('returns default slot id when stored', () => {
      const { storage } = createSessionStorage()
      storage.setItem(STORAGE_KEY, 'default')
      globalAny.sessionStorage = storage

      const result = getSelectedSlot()
      expect(result).toBe('default')
    })
  })

  describe('setSelectedSlot()', () => {
    test('stores valid slot id in sessionStorage', () => {
      const { storage, store } = createSessionStorage()
      globalAny.sessionStorage = storage

      setSelectedSlot('s12345678')
      expect(store.get(STORAGE_KEY)).toBe('s12345678')
    })

    test('stores default slot', () => {
      const { storage, store } = createSessionStorage()
      globalAny.sessionStorage = storage

      setSelectedSlot('default')
      expect(store.get(STORAGE_KEY)).toBe('default')
    })

    test('does not throw when sessionStorage.setItem throws', () => {
      globalAny.sessionStorage = {
        setItem: () => {
          throw new Error('write-failed')
        },
      } as unknown as Storage

      expect(() => {
        setSelectedSlot('s12345678')
      }).not.toThrow()
    })

    test('overwrites previous value', () => {
      const { storage, store } = createSessionStorage()
      storage.setItem(STORAGE_KEY, 's11111111')
      globalAny.sessionStorage = storage

      setSelectedSlot('s22222222')
      expect(store.get(STORAGE_KEY)).toBe('s22222222')
    })

    test('accepts slot with hyphens and underscores', () => {
      const { storage, store } = createSessionStorage()
      globalAny.sessionStorage = storage

      setSelectedSlot('my-slot_123')
      expect(store.get(STORAGE_KEY)).toBe('my-slot_123')
    })
  })

  describe('clearSelectedSlot()', () => {
    test('removes slot from sessionStorage', () => {
      const { storage, store } = createSessionStorage()
      storage.setItem(STORAGE_KEY, 's12345678')
      globalAny.sessionStorage = storage

      clearSelectedSlot()
      expect(store.has(STORAGE_KEY)).toBe(false)
    })

    test('succeeds even if slot was not set', () => {
      const { storage } = createSessionStorage()
      globalAny.sessionStorage = storage

      expect(() => {
        clearSelectedSlot()
      }).not.toThrow()
    })

    test('does not throw when sessionStorage.removeItem throws', () => {
      globalAny.sessionStorage = {
        removeItem: () => {
          throw new Error('remove-failed')
        },
      } as unknown as Storage

      expect(() => {
        clearSelectedSlot()
      }).not.toThrow()
    })

    test('does not throw when sessionStorage is unavailable', () => {
      delete globalAny.sessionStorage

      expect(() => {
        clearSelectedSlot()
      }).not.toThrow()
    })
  })

  describe('integration scenarios', () => {
    test('set, get, clear cycle', () => {
      const { storage } = createSessionStorage()
      globalAny.sessionStorage = storage

      expect(getSelectedSlot()).toBeNull()

      setSelectedSlot('s12345678')
      expect(getSelectedSlot()).toBe('s12345678')

      clearSelectedSlot()
      expect(getSelectedSlot()).toBeNull()
    })

    test('persists across multiple tabs (simulated)', () => {
      const { storage } = createSessionStorage()
      globalAny.sessionStorage = storage

      setSelectedSlot('s11111111')

      // Simulate another tab reading the value
      const result = getSelectedSlot()
      expect(result).toBe('s11111111')

      // Another tab clears it
      clearSelectedSlot()
      expect(getSelectedSlot()).toBeNull()
    })

    test('gracefully handles disrupted sessionStorage', () => {
      const { storage } = createSessionStorage()
      globalAny.sessionStorage = storage

      setSelectedSlot('s12345678')
      expect(getSelectedSlot()).toBe('s12345678')

      // Simulate storage becoming unavailable
      delete globalAny.sessionStorage

      // Operations should not throw
      expect(() => {
        getSelectedSlot()
      }).not.toThrow()

      expect(() => {
        setSelectedSlot('s87654321')
      }).not.toThrow()

      expect(() => {
        clearSelectedSlot()
      }).not.toThrow()

      // Restore and verify nothing was stored during disruption
      globalAny.sessionStorage = storage
      expect(getSelectedSlot()).toBe('s12345678') // Original value remains
    })
  })
})

describe('updateSlotProfile (U5)', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test('sends PATCH with patch and systemUser, returns the slot', async () => {
    let seen: { url: string; init?: RequestInit } | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen = { url: String(input), init }
      return Response.json({ slot: { id: 'a b', name: 'X' } })
    }) as unknown as typeof fetch
    const slot = await updateSlotProfile('alice', 'a b', { role: 'dev', emails: ['a@x.co'] })
    expect(seen!.url).toBe('/api/slots/a%20b/profile')
    expect(seen!.init?.method).toBe('PATCH')
    expect(JSON.parse(String(seen!.init?.body))).toEqual({
      role: 'dev',
      emails: ['a@x.co'],
      systemUser: 'alice',
    })
    expect(slot.id).toBe('a b')
  })

  test('400 invalid_profile rejects with code and field', async () => {
    globalThis.fetch = (async () =>
      Response.json({ error: 'invalid_profile', field: 'emails' }, { status: 400 })) as unknown as typeof fetch
    const err = await updateSlotProfile('alice', 'abc', { emails: ['x'] }).catch((e) => e)
    expect(err).toBeInstanceOf(SlotRequestError)
    expect(err.code).toBe('invalid_profile')
    expect(err.field).toBe('emails')
  })
})
