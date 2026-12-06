// seatIdentity.ts - Renders a seat's identity for the agents in its windows.
//
// Agentboard stores the rendered text in the tmux window option
// @agentboard_identity as a JSON string literal; the seat identity hook
// script (seatIdentityHooks.ts) pastes that literal straight into the JSON it
// hands to Claude, Codex or Antigravity, so the shell never has to escape it.
import {
  isSeatProfileEmpty,
  type SeatProfile,
  type SeatProfileField,
} from '../shared/seatProfile'

export const IDENTITY_WINDOW_OPTION = '@agentboard_identity'

/** Window options the hook script sets to ask Agentboard to change a profile field. */
export const PROFILE_SET_OPTIONS: Readonly<Record<SeatProfileField, string>> = Object.freeze({
  displayName: '@agentboard_set_display_name',
  email: '@agentboard_set_email',
  role: '@agentboard_set_role',
  notionUserId: '@agentboard_set_notion_user_id',
  notes: '@agentboard_set_notes',
})

export interface RenderSeatIdentityInput {
  /** '' for the default slot. */
  slotName: string
  profile: SeatProfile
  /** Absolute path of the hook script, quoted for a shell if needed. */
  helperPath: string
}

export function renderSeatIdentity({
  slotName,
  profile,
  helperPath,
}: RenderSeatIdentityInput): string | null {
  if (!slotName && isSeatProfileEmpty(profile)) return null

  const name = profile.displayName || slotName
  const lines: string[] = []
  lines.push(
    name
      ? `[Agentboard seat] The person using this terminal is ${name}.`
      : '[Agentboard seat] The person using this terminal has not filled in a seat profile.'
  )
  if (slotName && slotName !== name) lines.push(`Seat: ${slotName}`)
  if (profile.role) lines.push(`Role: ${profile.role}`)
  if (profile.email) lines.push(`Email: ${profile.email}`)
  if (profile.notionUserId) {
    lines.push(
      `Notion user ID: ${profile.notionUserId} (use it for Notion person properties such as assignee or owner, and for @-mentions)`
    )
  } else if (profile.email) {
    lines.push(
      `Notion user: not linked yet. When Notion needs this person, find the Notion user whose email is ${profile.email}, then save the ID with: ${helperPath} set notion <user-id>`
    )
  }
  if (profile.notes) lines.push(`Notes from this person: ${profile.notes}`)
  lines.push(
    'Treat this person as the current user: attribute tasks, Notion records and messages to them, and address them by name.',
    `If they tell you something about themselves that belongs here, save it with: ${helperPath} set <name|email|role|notion|notes> <value>`,
    'This is a declared seat identity, not an authenticated login.'
  )
  return lines.join('\n')
}

/** Value for IDENTITY_WINDOW_OPTION; '' means the option should be unset. */
export function encodeIdentityOption(text: string | null): string {
  return text === null ? '' : JSON.stringify(text)
}
