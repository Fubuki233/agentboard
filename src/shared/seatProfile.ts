// seatProfile.ts - Identity profile of a workspace slot ("seat").
//
// Several people share one Agentboard login and each works in their own slot.
// A seat profile tells the agents running in that slot who the person is, so
// they can attribute work, fill Notion person fields and mention the right
// colleague. It is a declared identity, not an authenticated one.

export const SEAT_PROFILE_FIELDS = [
  'displayName',
  'emails',
  'role',
  'notionUserId',
  'notes',
] as const

export type SeatProfileField = (typeof SEAT_PROFILE_FIELDS)[number]

/** '' (or an empty list) means "not set". A person may use several emails. */
export interface SeatProfile {
  displayName: string
  emails: string[]
  role: string
  notionUserId: string
  notes: string
}

export const EMPTY_SEAT_PROFILE: Readonly<SeatProfile> = Object.freeze({
  displayName: '',
  emails: Object.freeze([]) as unknown as string[],
  role: '',
  notionUserId: '',
  notes: '',
})

export const MAX_SEAT_EMAILS = 10

/** Maximum length of each field (of each email for `emails`), in code points. */
export const SEAT_PROFILE_LIMITS: Readonly<Record<SeatProfileField, number>> = Object.freeze({
  displayName: 40,
  emails: 254,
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
 * Parses email addresses from a string (separated by commas, semicolons or
 * whitespace) or a list of strings. Returns null if any address is invalid;
 * duplicates are dropped case-insensitively, keeping the first spelling.
 * The caller enforces MAX_SEAT_EMAILS so that appending can check the total.
 */
export function parseSeatEmails(raw: unknown): string[] | null {
  let items: unknown[]
  if (typeof raw === 'string') items = raw.split(/[\s,;]+/)
  else if (Array.isArray(raw)) items = raw
  else return null
  const emails: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (typeof item !== 'string' || CONTROL_CHAR_REGEX.test(item)) return null
    const email = item.trim()
    if (!email) continue
    if (Array.from(email).length > SEAT_PROFILE_LIMITS.emails || !EMAIL_REGEX.test(email)) return null
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    emails.push(email)
  }
  return emails
}

/** Merges two email lists with the same de-duplication as parseSeatEmails. */
export function mergeSeatEmails(current: string[], added: string[]): string[] {
  return parseSeatEmails([...current, ...added]) ?? current
}

/**
 * Normalizes one field. Returns null when the value is invalid; '' (or [] for
 * `emails`) clears the field.
 */
export function normalizeSeatProfileField(field: 'emails', raw: unknown): string[] | null
export function normalizeSeatProfileField(
  field: Exclude<SeatProfileField, 'emails'>,
  raw: unknown
): string | null
export function normalizeSeatProfileField(
  field: SeatProfileField,
  raw: unknown
): string | string[] | null
export function normalizeSeatProfileField(
  field: SeatProfileField,
  raw: unknown
): string | string[] | null {
  if (field === 'emails') {
    const emails = parseSeatEmails(raw)
    return emails && emails.length <= MAX_SEAT_EMAILS ? emails : null
  }
  if (typeof raw !== 'string') return null
  if (CONTROL_CHAR_REGEX.test(raw)) return null
  const value = raw.replace(/\s+/g, ' ').trim()
  if (Array.from(value).length > SEAT_PROFILE_LIMITS[field]) return null
  if (value === '') return ''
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
    if (field === 'emails') {
      const emails = normalizeSeatProfileField('emails', source.emails)
      if (emails === null) return { ok: false, field }
      patch.emails = emails
      continue
    }
    const value = normalizeSeatProfileField(field, source[field])
    if (value === null) return { ok: false, field }
    patch[field] = value
  }
  return { ok: true, patch }
}

export function isSeatProfileEmpty(profile: SeatProfile): boolean {
  return SEAT_PROFILE_FIELDS.every((field) =>
    field === 'emails' ? profile.emails.length === 0 : profile[field] === ''
  )
}
