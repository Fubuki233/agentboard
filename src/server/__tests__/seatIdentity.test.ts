import { describe, expect, test } from 'bun:test'
import { EMPTY_SEAT_PROFILE } from '../../shared/seatProfile'
import { encodeIdentityOption, renderSeatIdentity } from '../seatIdentity'

const helperPath = '/h/seat-identity.sh'

describe('seatIdentity render (A3)', () => {
  test('null only for default slot with empty profile', () => {
    expect(
      renderSeatIdentity({ slotName: '', profile: { ...EMPTY_SEAT_PROFILE }, helperPath })
    ).toBeNull()
    expect(
      renderSeatIdentity({
        slotName: '',
        profile: { ...EMPTY_SEAT_PROFILE, role: 'dev' },
        helperPath,
      })
    ).not.toBeNull()
    expect(
      renderSeatIdentity({ slotName: 'Work', profile: { ...EMPTY_SEAT_PROFILE }, helperPath })
    ).toContain('Work')
  })

  test('text content, notion lookup instruction, option encoding', () => {
    const id = '0123abcd-4567-89ab-cdef-0123456789ab'
    const full = renderSeatIdentity({
      slotName: 'Work',
      profile: {
        ...EMPTY_SEAT_PROFILE,
        displayName: 'Ann Lee',
        role: 'Designer',
        email: 'ann@x.io',
        notionUserId: id,
      },
      helperPath,
    }) as string
    for (const s of ['Ann Lee', 'Designer', 'ann@x.io', id, `${helperPath} set`]) {
      expect(full).toContain(s)
    }
    expect(full.toLowerCase()).toContain('not an authenticated login')

    const unlinked = renderSeatIdentity({
      slotName: 'Work',
      profile: { ...EMPTY_SEAT_PROFILE, email: 'ann@x.io' },
      helperPath,
    }) as string
    expect(unlinked).toContain('ann@x.io')
    expect(unlinked).toContain(`${helperPath} set notion`)

    expect(encodeIdentityOption(null)).toBe('')
    expect(encodeIdentityOption('a"b\nc')).toBe(JSON.stringify('a"b\nc'))
  })
})
