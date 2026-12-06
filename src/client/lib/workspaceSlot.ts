// workspaceSlot.ts - Per-tab workspace slot selection and the slot HTTP API.
//
// The selection lives in sessionStorage so each browser tab (and each fresh
// login) picks a slot on the picker screen, while reloads keep the choice.
import { isValidSlotId, type WorkspaceSlot } from '@shared/slots'
import type { SeatProfile, SeatProfileField } from '@shared/seatProfile'

const SELECTED_SLOT_KEY = 'agentboard-workspace-slot'

export function getSelectedSlot(): string | null {
  try {
    const stored = globalThis.sessionStorage.getItem(SELECTED_SLOT_KEY)
    return isValidSlotId(stored) ? stored : null
  } catch {
    return null
  }
}

export function setSelectedSlot(slotId: string): void {
  try {
    globalThis.sessionStorage.setItem(SELECTED_SLOT_KEY, slotId)
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts until reload.
  }
}

export function clearSelectedSlot(): void {
  try {
    globalThis.sessionStorage.removeItem(SELECTED_SLOT_KEY)
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

export type SlotApiError =
  | 'invalid_name'
  | 'duplicate_name'
  | 'limit_reached'
  | 'not_found'
  | 'default_slot'
  | 'slot_in_use'
  | 'invalid_profile'
  | 'unknown'

export class SlotRequestError extends Error {
  constructor(readonly code: SlotApiError, readonly field?: SeatProfileField) {
    super(code)
    this.name = 'SlotRequestError'
  }
}

const KNOWN_ERRORS = new Set<SlotApiError>([
  'invalid_name',
  'duplicate_name',
  'limit_reached',
  'not_found',
  'default_slot',
  'slot_in_use',
  'invalid_profile',
])

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  })
  if (!response.ok) {
    let code: SlotApiError = 'unknown'
    let field: SeatProfileField | undefined
    try {
      const body = await response.json() as { error?: unknown; field?: unknown }
      if (KNOWN_ERRORS.has(body.error as SlotApiError)) code = body.error as SlotApiError
      if (typeof body.field === 'string') field = body.field as SeatProfileField
    } catch {
      // Keep the generic error for non-JSON failures.
    }
    throw new SlotRequestError(code, field)
  }
  return response.json() as Promise<T>
}

export async function fetchSlots(systemUser: string): Promise<WorkspaceSlot[]> {
  const query = new URLSearchParams({ systemUser })
  const body = await request<{ slots: WorkspaceSlot[] }>(`/api/slots?${query}`)
  return body.slots
}

export async function createSlot(systemUser: string, name: string): Promise<WorkspaceSlot> {
  const body = await request<{ slot: WorkspaceSlot }>('/api/slots', {
    method: 'POST',
    body: JSON.stringify({ systemUser, name }),
  })
  return body.slot
}

export async function renameSlot(
  systemUser: string,
  slotId: string,
  name: string
): Promise<WorkspaceSlot> {
  const body = await request<{ slot: WorkspaceSlot }>(
    `/api/slots/${encodeURIComponent(slotId)}`,
    { method: 'PATCH', body: JSON.stringify({ systemUser, name }) }
  )
  return body.slot
}

export async function deleteSlot(systemUser: string, slotId: string): Promise<void> {
  const query = new URLSearchParams({ systemUser })
  await request<{ ok: true }>(
    `/api/slots/${encodeURIComponent(slotId)}?${query}`,
    { method: 'DELETE' }
  )
}

export async function updateSlotProfile(
  systemUser: string,
  slotId: string,
  patch: Partial<SeatProfile>
): Promise<WorkspaceSlot> {
  const body = await request<{ slot: WorkspaceSlot }>(
    `/api/slots/${encodeURIComponent(slotId)}/profile`,
    { method: 'PATCH', body: JSON.stringify({ ...patch, systemUser }) }
  )
  return body.slot
}
