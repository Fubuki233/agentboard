// seatProfiles.ts - Persistent identity profiles of workspace slots.
//
// Profiles live in their own table so the implicit default slot, which has no
// row in workspace_slots, can still have one. A profile whose fields are all
// empty is not stored. Emails are kept as a JSON array.
import type { Database } from 'bun:sqlite'
import {
  isSeatProfileEmpty,
  parseSeatEmails,
  type SeatProfile,
} from '../shared/seatProfile'

export interface SeatProfileStore {
  get: (systemUser: string, slotId: string) => SeatProfile
  /** Merges the patch into the stored profile and returns the result. */
  update: (systemUser: string, slotId: string, patch: Partial<SeatProfile>) => SeatProfile
  remove: (systemUser: string, slotId: string) => void
}

interface ProfileRow {
  display_name: string
  emails: string
  role: string
  notion_user_id: string
  notes: string
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS workspace_slot_profiles (
  system_user TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  emails TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT '',
  notion_user_id TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (system_user, slot_id)
);
`

function parseStoredEmails(text: string): string[] {
  try {
    return parseSeatEmails(JSON.parse(text)) ?? []
  } catch {
    return []
  }
}

function emptyProfile(): SeatProfile {
  return { displayName: '', emails: [], role: '', notionUserId: '', notes: '' }
}

function toProfile(row: ProfileRow): SeatProfile {
  return {
    displayName: row.display_name,
    emails: parseStoredEmails(row.emails),
    role: row.role,
    notionUserId: row.notion_user_id,
    notes: row.notes,
  }
}

export function createSeatProfileStore(db: Database): SeatProfileStore {
  db.exec(CREATE_TABLE_SQL)

  const selectOne = db.prepare<ProfileRow, [string, string]>(
    `SELECT display_name, emails, role, notion_user_id, notes
     FROM workspace_slot_profiles WHERE system_user = ? AND slot_id = ?`
  )
  const upsert = db.prepare(
    `INSERT INTO workspace_slot_profiles
       (system_user, slot_id, display_name, emails, role, notion_user_id, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (system_user, slot_id) DO UPDATE SET
       display_name = excluded.display_name,
       emails = excluded.emails,
       role = excluded.role,
       notion_user_id = excluded.notion_user_id,
       notes = excluded.notes,
       updated_at = excluded.updated_at`
  )
  const deleteOne = db.prepare(
    'DELETE FROM workspace_slot_profiles WHERE system_user = ? AND slot_id = ?'
  )

  const get = (systemUser: string, slotId: string): SeatProfile => {
    const row = selectOne.get(systemUser, slotId)
    return row ? toProfile(row) : emptyProfile()
  }

  return {
    get,

    update: (systemUser, slotId, patch) => {
      const current = get(systemUser, slotId)
      const next: SeatProfile = {
        displayName: patch.displayName ?? current.displayName,
        emails: patch.emails ? [...patch.emails] : current.emails,
        role: patch.role ?? current.role,
        notionUserId: patch.notionUserId ?? current.notionUserId,
        notes: patch.notes ?? current.notes,
      }
      if (isSeatProfileEmpty(next)) {
        deleteOne.run(systemUser, slotId)
      } else {
        upsert.run(
          systemUser,
          slotId,
          next.displayName,
          JSON.stringify(next.emails),
          next.role,
          next.notionUserId,
          next.notes,
          new Date().toISOString()
        )
      }
      return next
    },

    remove: (systemUser, slotId) => {
      deleteOne.run(systemUser, slotId)
    },
  }
}
