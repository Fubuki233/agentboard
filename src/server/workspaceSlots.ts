// workspaceSlots.ts - Persistent workspace slots per Unix system user.
//
// Slots are stored in the agentboard SQLite database. The default slot is
// implicit: it always exists, is never stored, and cannot be renamed or removed.
import { randomBytes } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import {
  DEFAULT_SLOT_ID,
  MAX_SLOTS_PER_USER,
  normalizeSlotName,
  type WorkspaceSlot,
} from '../shared/slots'

/** tmux window user option that records which slot created the window. */
export const SLOT_WINDOW_OPTION = '@agentboard_slot'

/** tmux arguments that put a window in a slot; the default slot unsets the tag. */
export function slotWindowOptionArgs(tmuxWindow: string, slotId: string): string[] {
  return slotId === DEFAULT_SLOT_ID
    ? ['set-option', '-wu', '-t', tmuxWindow, SLOT_WINDOW_OPTION]
    : ['set-option', '-w', '-t', tmuxWindow, SLOT_WINDOW_OPTION, slotId]
}

export type StoredWorkspaceSlot = Omit<WorkspaceSlot, 'sessionCount'>

type SlotNameError = 'invalid_name' | 'duplicate_name'
export type CreateSlotResult =
  | { ok: true; slot: StoredWorkspaceSlot }
  | { ok: false; error: SlotNameError | 'limit_reached' }
export type RenameSlotResult =
  | { ok: true; slot: StoredWorkspaceSlot }
  | { ok: false; error: SlotNameError | 'not_found' | 'default_slot' }
export type RemoveSlotResult =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'default_slot' }

export interface WorkspaceSlotStore {
  list: (systemUser: string) => StoredWorkspaceSlot[]
  has: (systemUser: string, slotId: string) => boolean
  create: (systemUser: string, rawName: unknown) => CreateSlotResult
  rename: (systemUser: string, slotId: string, rawName: unknown) => RenameSlotResult
  remove: (systemUser: string, slotId: string) => RemoveSlotResult
}

interface SlotRow {
  slot_id: string
  name: string
  created_at: string
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS workspace_slots (
  system_user TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (system_user, slot_id)
);
`

function toSlot(row: SlotRow): StoredWorkspaceSlot {
  return { id: row.slot_id, name: row.name, createdAt: row.created_at }
}

function generateSlotId(): string {
  return `s${randomBytes(4).toString('hex')}`
}

export function createWorkspaceSlotStore(db: Database): WorkspaceSlotStore {
  db.exec(CREATE_TABLE_SQL)

  const selectAll = db.prepare<SlotRow, [string]>(
    `SELECT slot_id, name, created_at FROM workspace_slots
     WHERE system_user = ? ORDER BY created_at, rowid`
  )
  const selectOne = db.prepare<SlotRow, [string, string]>(
    'SELECT slot_id, name, created_at FROM workspace_slots WHERE system_user = ? AND slot_id = ?'
  )
  const insert = db.prepare(
    'INSERT INTO workspace_slots (system_user, slot_id, name, created_at) VALUES (?, ?, ?, ?)'
  )
  const updateName = db.prepare(
    'UPDATE workspace_slots SET name = ? WHERE system_user = ? AND slot_id = ?'
  )
  const deleteOne = db.prepare(
    'DELETE FROM workspace_slots WHERE system_user = ? AND slot_id = ?'
  )

  const defaultSlot: StoredWorkspaceSlot = {
    id: DEFAULT_SLOT_ID,
    name: '',
    createdAt: new Date(0).toISOString(),
  }

  const nameTaken = (systemUser: string, name: string, exceptId?: string) => {
    const lowered = name.toLowerCase()
    return selectAll.all(systemUser).some(
      (row) => row.slot_id !== exceptId && row.name.toLowerCase() === lowered
    )
  }

  return {
    list: (systemUser) => [defaultSlot, ...selectAll.all(systemUser).map(toSlot)],

    has: (systemUser, slotId) =>
      slotId === DEFAULT_SLOT_ID || selectOne.get(systemUser, slotId) !== null,

    create: (systemUser, rawName) => {
      const name = normalizeSlotName(rawName)
      if (!name) return { ok: false, error: 'invalid_name' }
      if (selectAll.all(systemUser).length >= MAX_SLOTS_PER_USER) {
        return { ok: false, error: 'limit_reached' }
      }
      if (nameTaken(systemUser, name)) return { ok: false, error: 'duplicate_name' }
      let id = generateSlotId()
      while (id === DEFAULT_SLOT_ID || selectOne.get(systemUser, id)) id = generateSlotId()
      const createdAt = new Date().toISOString()
      insert.run(systemUser, id, name, createdAt)
      return { ok: true, slot: { id, name, createdAt } }
    },

    rename: (systemUser, slotId, rawName) => {
      if (slotId === DEFAULT_SLOT_ID) return { ok: false, error: 'default_slot' }
      const row = selectOne.get(systemUser, slotId)
      if (!row) return { ok: false, error: 'not_found' }
      const name = normalizeSlotName(rawName)
      if (!name) return { ok: false, error: 'invalid_name' }
      if (nameTaken(systemUser, name, slotId)) return { ok: false, error: 'duplicate_name' }
      updateName.run(name, systemUser, slotId)
      return { ok: true, slot: { ...toSlot(row), name } }
    },

    remove: (systemUser, slotId) => {
      if (slotId === DEFAULT_SLOT_ID) return { ok: false, error: 'default_slot' }
      if (!selectOne.get(systemUser, slotId)) return { ok: false, error: 'not_found' }
      deleteOne.run(systemUser, slotId)
      return { ok: true }
    },
  }
}
