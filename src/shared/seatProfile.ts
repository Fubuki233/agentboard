// seatProfile.ts - Identity profile of a workspace slot ("seat").
//
// Several people share one Agentboard login and each works in their own slot.
// A seat profile tells the agents running in that slot who the person is, so
// they can attribute work, fill Notion person fields and mention the right
// colleague. It is a declared identity, not an authenticated one.

export const SEAT_PROFILE_FIELDS = [
  'displayName',
  'email',
  'role',
  'notionUserId',
  'notes',
] as const

export type SeatProfileField = (typeof SEAT_PROFILE_FIELDS)[number]

/** Every field is a string; '' means "not set". */
export type SeatProfile = Record<SeatProfileField, string>

export const EMPTY_SEAT_PROFILE: Readonly<SeatProfile> = Object.freeze({
  displayName: '',
  email: '',
  role: '',
  notionUserId: '',
  notes: '',
})

/** Maximum length of each field, in code points. */
export const SEAT_PROFILE_LIMITS: Readonly<Record<SeatProfileField, number>> = Object.freeze({
  displayName: 40,
  email: 254,
  role: 60,
  notionUserId: 36,
  notes: 500,
})

// C0/C1 control characters and DEL, except tab, newline and carriage return.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const NOTION_ID_REGEX = /^[0-9a-f]{32}$/

function normalizeNotionUserId(value: string): string | null {
  const hex = value.toLowerCase().replace(/-/g, '')
  if (!NOTION_ID_REGEX.test(hex)) return null
  // Dashes are only accepted in the canonical UUID positions.
  if (value.includes('-') && value.toLowerCase() !== toDashedUuid(hex)) return null
  return toDashedUuid(hex)
}

function toDashedUuid(hex: string): string {
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-')
}

/**
 * Normalizes one field. Returns null when the value is invalid and '' when
 * the field is cleared.
 */
export function normalizeSeatProfileField(
  field: SeatProfileField,
  raw: unknown
): string | null {
  if (typeof raw !== 'string') return null
  if (CONTROL_CHAR_REGEX.test(raw)) return null
  const value = raw.replace(/\s+/g, ' ').trim()
  if (Array.from(value).length > SEAT_PROFILE_LIMITS[field]) return null
  if (value === '') return ''
  if (field === 'email') return EMAIL_REGEX.test(value) ? value : null
  if (field === 'notionUserId') return normalizeNotionUserId(value)
  return value
}

export type SeatProfilePatchResult =
  | { ok: true; patch: Partial<SeatProfile> }
  | { ok: false; field?: SeatProfileField }

/** Validates a partial profile from an untrusted source; unknown keys are ignored. */
export function normalizeSeatProfilePatch(raw: unknown): SeatProfilePatchResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false }
  const source = raw as Record<string, unknown>
  const patch: Partial<SeatProfile> = {}
  for (const field of SEAT_PROFILE_FIELDS) {
    if (!(field in source)) continue
    const value = normalizeSeatProfileField(field, source[field])
    if (value === null) return { ok: false, field }
    patch[field] = value
  }
  return { ok: true, patch }
}

export function isSeatProfileEmpty(profile: SeatProfile): boolean {
  return SEAT_PROFILE_FIELDS.every((field) => profile[field] === '')
}
