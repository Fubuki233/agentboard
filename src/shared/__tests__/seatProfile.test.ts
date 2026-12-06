import { describe, expect, test } from 'bun:test'
import {
  normalizeSeatProfileField,
  normalizeSeatProfilePatch,
} from '../seatProfile'

describe('seatProfile normalization (A1)', () => {
  test('email and notion id accept/reject rules', () => {
    expect(normalizeSeatProfileField('emails', 'a@x.co, B@y.io a@X.co')).toEqual(['a@x.co', 'B@y.io'])
    expect(normalizeSeatProfileField('emails', ['a@x.co', 'bad'])).toBeNull()
    expect(normalizeSeatProfileField('emails', 'a@x.co nope')).toBeNull()
    expect(normalizeSeatProfileField('emails', 42)).toBeNull()
    const eleven = Array.from({ length: 11 }, (_, i) => `u${i}@x.co`)
    expect(normalizeSeatProfileField('emails', eleven)).toBeNull()
    expect(normalizeSeatProfileField('emails', eleven.slice(0, 10))).toHaveLength(10)
    expect(normalizeSeatProfileField('emails', [])).toEqual([])
    expect(normalizeSeatProfileField('emails', '')).toEqual([])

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

    expect(normalizeSeatProfilePatch({ emails: ['bad'], role: 'dev' })).toEqual({
      ok: false,
      field: 'emails',
    })
    const ok = normalizeSeatProfilePatch({ role: 'dev', bogus: 'x' })
    expect(ok).toEqual({ ok: true, patch: { role: 'dev' } })
    expect(normalizeSeatProfilePatch([])).toMatchObject({ ok: false })
    expect(normalizeSeatProfilePatch('x')).toMatchObject({ ok: false })
  })
})
