// slots.ts - Workspace slot identifiers shared by client and server.
//
// A slot is a named workspace inside one Unix system user. People sharing an
// Agentboard login each pick a slot, and only see the sessions created in it.
// Sessions without a slot tag (older or external tmux windows) belong to the
// implicit default slot.
import type { SeatProfile } from './seatProfile'

export const DEFAULT_SLOT_ID = 'default'
export const MAX_SLOT_NAME_LENGTH = 40
export const MAX_SLOTS_PER_USER = 24

const SLOT_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/
// C0/C1 control characters and DEL.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f-\u009f]/

export interface WorkspaceSlot {
  id: string
  /** Empty for the default slot; the client renders a translated label. */
  name: string
  createdAt: string
  /** Live tmux sessions currently tagged with this slot. */
  sessionCount: number
  /** Who works in this slot; sent by the server, absent in older responses. */
  profile?: SeatProfile
}

export function isValidSlotId(id: unknown): id is string {
  return typeof id === 'string' && SLOT_ID_REGEX.test(id)
}

export function resolveSlotId(raw: string | null | undefined): string {
  const trimmed = raw?.trim()
  return isValidSlotId(trimmed) ? trimmed : DEFAULT_SLOT_ID
}

export function normalizeSlotName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (CONTROL_CHAR_REGEX.test(raw.replace(/[\t\n\r]/g, ' '))) return null
  const name = raw.trim().replace(/\s+/g, ' ')
  const length = Array.from(name).length
  return length >= 1 && length <= MAX_SLOT_NAME_LENGTH ? name : null
}

export function getSessionSlotId(item: { slot?: string | null }): string {
  return resolveSlotId(item.slot)
}
