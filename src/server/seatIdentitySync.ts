// seatIdentitySync.ts - Keeps every window's seat identity in step with its slot.
//
// One reconcile pass lists all windows of the local tmux server and:
// 1. applies profile changes the hook script requested through the
//    @agentboard_set_* and @agentboard_add_email window options, then clears
//    those options;
// 2. writes (or clears) @agentboard_identity on each eligible window so the
//    agents in it see who works in that seat.
// Polling keeps it self-healing: new windows, windows moved to another slot
// and profile edits all converge within one interval without hooks into
// every code path that creates or retags windows.
import { resolveSlotId } from '../shared/slots'
import {
  MAX_SEAT_EMAILS,
  SEAT_PROFILE_FIELDS,
  mergeSeatEmails,
  normalizeSeatProfileField,
  parseSeatEmails,
  type SeatProfile,
  type SeatProfileField,
} from '../shared/seatProfile'
import type { SeatProfileStore } from './seatProfiles'
import type { WorkspaceSlotStore } from './workspaceSlots'
import {
  ADD_EMAIL_OPTION,
  IDENTITY_WINDOW_OPTION,
  PROFILE_SET_OPTIONS,
  encodeIdentityOption,
  renderSeatIdentity,
} from './seatIdentity'

export interface SeatIdentitySyncDeps {
  /** Runs tmux with the given arguments and resolves with stdout; may throw. */
  runTmux: (args: string[]) => Promise<string>
  /** Agentboard's own tmux session; its windows belong to a seat even untagged. */
  managedSession: string
  /** Unix user that owns the local tmux server. */
  systemUser: string
  slotStore: WorkspaceSlotStore
  profileStore: SeatProfileStore
  helperPath: string
  onProfileChanged?: (systemUser: string, slotId: string) => void
  logger?: { warn: (event: string, data?: Record<string, unknown>) => void }
}

export interface SeatIdentitySync {
  reconcile: () => Promise<void>
  start: (intervalMs: number) => void
  stop: () => void
}

const SET_OPTION_LIST = SEAT_PROFILE_FIELDS.map((field) => PROFILE_SET_OPTIONS[field])

export const SEAT_IDENTITY_LIST_FORMAT = [
  '#{session_name}',
  '#{window_id}',
  '#{@agentboard_slot}',
  `#{${IDENTITY_WINDOW_OPTION}}`,
  ...SET_OPTION_LIST.map((option) => `#{${option}}`),
  `#{${ADD_EMAIL_OPTION}}`,
].join('\t')

const FIELD_COUNT = 5 + SET_OPTION_LIST.length

interface WindowState {
  id: string
  eligible: boolean
  slotTag: string
  identity: string
  requests: Partial<Record<SeatProfileField, string>>
  addEmail: string
}

function parseWindows(output: string, managedSession: string): WindowState[] {
  const windows = new Map<string, WindowState>()
  for (const rawLine of output.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (!line) continue
    const parts = line.split('\t')
    if (parts.length !== FIELD_COUNT) continue
    const [sessionName, id, slotTag, identity, ...requestValues] = parts
    const setValues = requestValues.slice(0, SET_OPTION_LIST.length)
    const addEmail = requestValues[SET_OPTION_LIST.length] ?? ''
    if (!id) continue
    const requests: WindowState['requests'] = {}
    SEAT_PROFILE_FIELDS.forEach((field, index) => {
      if (setValues[index]) requests[field] = setValues[index]
    })
    // Grouped sessions list the same window again; it counts once.
    const existing = windows.get(id)
    if (existing) {
      existing.eligible ||= sessionName === managedSession
      continue
    }
    windows.set(id, {
      id,
      eligible: sessionName === managedSession || slotTag.trim() !== '',
      slotTag,
      identity,
      requests,
      addEmail,
    })
  }
  return [...windows.values()]
}

export function createSeatIdentitySync(deps: SeatIdentitySyncDeps): SeatIdentitySync {
  const { runTmux, managedSession, systemUser, slotStore, profileStore, helperPath } = deps
  let running: Promise<void> | null = null
  let rerun = false
  let timer: ReturnType<typeof setInterval> | null = null

  const run = async (args: string[]) => {
    try {
      await runTmux(args)
    } catch (error) {
      deps.logger?.warn('seat_identity_tmux_failed', {
        command: args[0],
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const hasRequests = (window: WindowState) =>
    window.addEmail !== '' || Object.keys(window.requests).length > 0

  const applyRequests = async (window: WindowState, slotId: string | null) => {
    const patch: Partial<SeatProfile> = {}
    const invalid = (field: string) =>
      deps.logger?.warn('seat_profile_request_invalid', { field, window: window.id })
    for (const [field, raw] of Object.entries(window.requests) as Array<[SeatProfileField, string]>) {
      // The script writes a single space to mean "clear"; tmux cannot hold ''.
      const value = normalizeSeatProfileField(field, raw.trim())
      if (value === null) invalid(field)
      else Object.assign(patch, { [field]: value })
      await run(['set-option', '-wu', '-t', window.id, PROFILE_SET_OPTIONS[field]])
    }
    if (window.addEmail) {
      const added = parseSeatEmails(window.addEmail)
      const base = patch.emails ?? (slotId === null ? [] : profileStore.get(systemUser, slotId).emails)
      const merged = added ? mergeSeatEmails(base, added) : null
      if (merged && merged.length <= MAX_SEAT_EMAILS) patch.emails = merged
      else invalid('emails')
      await run(['set-option', '-wu', '-t', window.id, ADD_EMAIL_OPTION])
    }
    if (slotId === null || Object.keys(patch).length === 0) return false
    profileStore.update(systemUser, slotId, patch)
    return true
  }

  const reconcileOnce = async () => {
    let output: string
    try {
      output = await runTmux(['list-windows', '-a', '-F', SEAT_IDENTITY_LIST_FORMAT])
    } catch {
      return // No tmux server yet; the next pass tries again.
    }
    const slotNames = new Map(slotStore.list(systemUser).map((slot) => [slot.id, slot.name]))
    const windows = parseWindows(output, managedSession).filter((window) => window.eligible)

    const changedSlots = new Set<string>()
    for (const window of windows) {
      if (!hasRequests(window)) continue
      const slotId = resolveSlotId(window.slotTag)
      const known = slotNames.has(slotId) ? slotId : null
      if (await applyRequests(window, known)) changedSlots.add(slotId)
    }

    for (const window of windows) {
      const slotId = resolveSlotId(window.slotTag)
      const slotName = slotNames.get(slotId)
      const desired = slotName === undefined
        ? ''
        : encodeIdentityOption(renderSeatIdentity({
            slotName,
            profile: profileStore.get(systemUser, slotId),
            helperPath,
          }))
      if (desired === window.identity) continue
      await run(desired
        ? ['set-option', '-w', '-t', window.id, IDENTITY_WINDOW_OPTION, desired]
        : ['set-option', '-wu', '-t', window.id, IDENTITY_WINDOW_OPTION])
    }

    for (const slotId of changedSlots) deps.onProfileChanged?.(systemUser, slotId)
  }

  const reconcile = (): Promise<void> => {
    if (running) {
      rerun = true
      return running
    }
    running = (async () => {
      try {
        do {
          rerun = false
          await reconcileOnce()
        } while (rerun)
      } finally {
        running = null
      }
    })()
    return running
  }

  return {
    reconcile,
    start: (intervalMs) => {
      if (timer) return
      void reconcile()
      timer = setInterval(() => void reconcile(), intervalMs)
      timer.unref?.()
    },
    stop: () => {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}
