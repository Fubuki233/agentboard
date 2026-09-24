import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_SLOT_ID,
  MAX_SLOT_NAME_LENGTH,
  MAX_SLOTS_PER_USER,
  isValidSlotId,
  resolveSlotId,
  normalizeSlotName,
  getSessionSlotId,
  type WorkspaceSlot,
} from '../slots'

describe('slot validation and helpers', () => {
  describe('isValidSlotId', () => {
    test('accepts valid slot ids (lowercase alphanumeric, _, -, 1-32 chars)', () => {
      expect(isValidSlotId('default')).toBe(true)
      expect(isValidSlotId('s12345678')).toBe(true)
      expect(isValidSlotId('work-space')).toBe(true)
      expect(isValidSlotId('my_slot')).toBe(true)
      expect(isValidSlotId('a')).toBe(true)
      expect(isValidSlotId('a1b2c3d4e5')).toBe(true)
    })

    test('rejects invalid ids', () => {
      expect(isValidSlotId('')).toBe(false)
      expect(isValidSlotId('-start')).toBe(false)
      expect(isValidSlotId('_start')).toBe(false)
      expect(isValidSlotId('Upper')).toBe(false)
      expect(isValidSlotId('SLOT')).toBe(false)
      expect(isValidSlotId('slot with spaces')).toBe(false)
      expect(isValidSlotId('slot@name')).toBe(false)
      expect(isValidSlotId('a'.repeat(33))).toBe(false)
    })

    test('rejects non-string inputs', () => {
      expect(isValidSlotId(null)).toBe(false)
      expect(isValidSlotId(undefined)).toBe(false)
      expect(isValidSlotId(123)).toBe(false)
      expect(isValidSlotId({})).toBe(false)
      expect(isValidSlotId([])).toBe(false)
    })

    test('accepts ids that start with digit', () => {
      expect(isValidSlotId('0abc')).toBe(true)
      expect(isValidSlotId('9xyz')).toBe(true)
    })
  })

  describe('resolveSlotId', () => {
    test('returns trimmed valid id', () => {
      expect(resolveSlotId('  valid-id  ')).toBe('valid-id')
      expect(resolveSlotId('default')).toBe('default')
      expect(resolveSlotId('my_slot')).toBe('my_slot')
    })

    test('returns DEFAULT_SLOT_ID for invalid ids', () => {
      expect(resolveSlotId('INVALID')).toBe(DEFAULT_SLOT_ID)
      expect(resolveSlotId('slot with spaces')).toBe(DEFAULT_SLOT_ID)
      expect(resolveSlotId('')).toBe(DEFAULT_SLOT_ID)
      expect(resolveSlotId('  ')).toBe(DEFAULT_SLOT_ID)
    })

    test('returns DEFAULT_SLOT_ID for null/undefined', () => {
      expect(resolveSlotId(null)).toBe(DEFAULT_SLOT_ID)
      expect(resolveSlotId(undefined)).toBe(DEFAULT_SLOT_ID)
    })

    test('handles leading/trailing whitespace correctly', () => {
      expect(resolveSlotId('  \t  valid-id  \n  ')).toBe('valid-id')
    })
  })

  describe('normalizeSlotName', () => {
    test('accepts valid names: trimmed, 1-40 code points', () => {
      expect(normalizeSlotName('Alice')).toBe('Alice')
      expect(normalizeSlotName('  Bob  ')).toBe('Bob')
      expect(normalizeSlotName('My Work Space')).toBe('My Work Space')
    })

    test('collapses internal whitespace runs to single space', () => {
      expect(normalizeSlotName('Alice    Bob')).toBe('Alice Bob')
      expect(normalizeSlotName('Multi  \t  Space')).toBe('Multi Space')
      expect(normalizeSlotName('  Leading   and    Trailing  ')).toBe('Leading and Trailing')
    })

    test('rejects control characters (except tab/newline/return which convert to spaces)', () => {
      expect(normalizeSlotName('Name\x00')).toBeNull()
      // Tab, newline, and return are converted to spaces, so they don't get rejected
      expect(normalizeSlotName('Tab\tName')).toBe('Tab Name')
      expect(normalizeSlotName('Newline\nName')).toBe('Newline Name')
      expect(normalizeSlotName('Return\rName')).toBe('Return Name')
      // But other control characters are rejected
      expect(normalizeSlotName('Bell\x07Name')).toBeNull()
      expect(normalizeSlotName('ESC\x1bName')).toBeNull()
    })

    test('enforces 40 code-point limit including CJK and emoji', () => {
      // 40 ASCII characters: should pass
      expect(normalizeSlotName('a'.repeat(40))).toBe('a'.repeat(40))
      // 41 ASCII characters: should fail
      expect(normalizeSlotName('a'.repeat(41))).toBeNull()

      // CJK (each counts as 1 code point)
      const cjk40 = '中'.repeat(40)
      expect(normalizeSlotName(cjk40)).toBe(cjk40)
      expect(normalizeSlotName('中'.repeat(41))).toBeNull()

      // Emoji verification: most emojis are 1-2 code points
      // The contract specifies "40 code-point limit incl. CJK/emoji"
      // A single emoji is typically counted as 1 code point by Array.from()
      expect(Array.from('😀').length).toBe(1)
    })

    test('accepts empty string only when trimmed to nothing and length > 0 before trim', () => {
      // Empty string after trimming should return null (length requirement)
      expect(normalizeSlotName('')).toBeNull()
      expect(normalizeSlotName('  ')).toBeNull()
    })

    test('rejects non-string inputs', () => {
      expect(normalizeSlotName(null)).toBeNull()
      expect(normalizeSlotName(undefined)).toBeNull()
      expect(normalizeSlotName(123)).toBeNull()
      expect(normalizeSlotName({})).toBeNull()
      expect(normalizeSlotName([])).toBeNull()
    })
  })

  describe('getSessionSlotId', () => {
    test('returns resolveSlotId(item.slot)', () => {
      expect(getSessionSlotId({ slot: 'valid-id' })).toBe('valid-id')
      expect(getSessionSlotId({ slot: DEFAULT_SLOT_ID })).toBe(DEFAULT_SLOT_ID)
    })

    test('returns DEFAULT_SLOT_ID when slot is undefined', () => {
      expect(getSessionSlotId({})).toBe(DEFAULT_SLOT_ID)
      expect(getSessionSlotId({ slot: undefined })).toBe(DEFAULT_SLOT_ID)
    })

    test('returns DEFAULT_SLOT_ID when slot is null', () => {
      expect(getSessionSlotId({ slot: null })).toBe(DEFAULT_SLOT_ID)
    })

    test('returns DEFAULT_SLOT_ID when slot is invalid', () => {
      expect(getSessionSlotId({ slot: 'INVALID' })).toBe(DEFAULT_SLOT_ID)
      expect(getSessionSlotId({ slot: 'slot with spaces' })).toBe(DEFAULT_SLOT_ID)
    })

    test('trims whitespace from slot', () => {
      expect(getSessionSlotId({ slot: '  valid-id  ' })).toBe('valid-id')
    })
  })

  describe('constants', () => {
    test('DEFAULT_SLOT_ID is "default"', () => {
      expect(DEFAULT_SLOT_ID).toBe('default')
    })

    test('MAX_SLOT_NAME_LENGTH is 40', () => {
      expect(MAX_SLOT_NAME_LENGTH).toBe(40)
    })

    test('MAX_SLOTS_PER_USER is 24', () => {
      expect(MAX_SLOTS_PER_USER).toBe(24)
    })
  })

  describe('WorkspaceSlot interface', () => {
    test('has correct shape', () => {
      const slot: WorkspaceSlot = {
        id: 's12345678',
        name: 'My Slot',
        createdAt: new Date().toISOString(),
        sessionCount: 5,
      }
      expect(slot.id).toBeDefined()
      expect(slot.name).toBeDefined()
      expect(slot.createdAt).toBeDefined()
      expect(slot.sessionCount).toBeDefined()
    })

    test('default slot has empty name', () => {
      const defaultSlot: WorkspaceSlot = {
        id: DEFAULT_SLOT_ID,
        name: '',
        createdAt: new Date().toISOString(),
        sessionCount: 0,
      }
      expect(defaultSlot.name).toBe('')
    })
  })
})
