import { describe, expect, test } from 'bun:test'
import {
  normalizeSeatProfileField,
  normalizeSeatProfilePatch,
} from '../seatProfile'

describe('seatProfile normalization (A1)', () => {
  test('email and notion id accept/reject rules', () => {
    expect(normalizeSeatProfileField('email', '  a@b.co ')).toBe('a@b.co')
    expect(normalizeSeatProfileField('email', 'a@b')).toBeNull()
    expect(normalizeSeatProfileField('email', 'a b@c.d')).toBeNull()
    expect(normalizeSeatProfileField('email', 42)).toBeNull()
    expect(normalizeSeatProfileField('email', '')).toBe('')

    const dashed = '0123abcd-4567-89ab-cdef-0123456789ab'
    const hex = dashed.replace(/-/g, '')
    expect(normalizeSeatProfileField('notionUserId', hex)).toBe(dashed)
    expect(normalizeSeatProfileField('notionUserId', hex.toUpperCase())).toBe(dashed)
    expect(normalizeSeatProfileField('notionUserId', dashed.toUpperCase())).toBe(dashed)
    expect(normalizeSeatProfileField('notionUserId', hex.slice(1))).toBeNull()
    expect(normalizeSeatProfileField('notionUserId', 'z'.repeat(32))).toBeNull()
    expect(normalizeSeatProfileField('notionUserId', '')).toBe('')
  })

  test('limits, control chars and patch reporting', () => {
    expect(normalizeSeatProfileField('displayName', 'x'.repeat(40))).toBe('x'.repeat(40))
    expect(normalizeSeatProfileField('displayName', 'x'.repeat(41))).toBeNull()
    expect(normalizeSeatProfileField('role', 'bad\x07role')).toBeNull()
    expect(normalizeSeatProfileField('role', 'a\tb\nc')).toBe('a b c')

    expect(normalizeSeatProfilePatch({ email: 'bad', role: 'dev' })).toEqual({
      ok: false,
      field: 'email',
    })
    const ok = normalizeSeatProfilePatch({ role: 'dev', bogus: 'x' })
    expect(ok).toEqual({ ok: true, patch: { role: 'dev' } })
    expect(normalizeSeatProfilePatch([])).toMatchObject({ ok: false })
    expect(normalizeSeatProfilePatch('x')).toMatchObject({ ok: false })
  })
})
