// seatIdentityService.ts - Wires seat identity into the server at startup.
//
// Creates the profile store (always, so the API can edit profiles), and when
// the feature is enabled installs the agent hooks and starts the window sync.
import type { Database } from 'bun:sqlite'
import { createSeatProfileStore, type SeatProfileStore } from './seatProfiles'
import { createSeatIdentitySync } from './seatIdentitySync'
import {
  defaultHookInstallPaths,
  installSeatIdentityHooks,
  seatIdentityCommand,
  type HookInstallPaths,
} from './seatIdentityHooks'
import type { WorkspaceSlotStore } from './workspaceSlots'

const SYNC_INTERVAL_MS = 3000

export interface SeatIdentityServiceOptions {
  enabled: boolean
  db: Database
  slotStore: WorkspaceSlotStore
  /** Unix user that owns the local tmux server. */
  systemUser: string
  managedSession: string
  runTmux: (args: string[]) => Promise<string>
  logger: {
    info: (event: string, data?: Record<string, unknown>) => void
    warn: (event: string, data?: Record<string, unknown>) => void
  }
  hookPaths?: HookInstallPaths
}

export interface SeatIdentityService {
  profileStore: SeatProfileStore
  /** Pushes a changed profile to the windows of that slot right away. */
  profileChanged: (systemUser: string, slotId: string) => void
}

export function startSeatIdentityService(options: SeatIdentityServiceOptions): SeatIdentityService {
  const profileStore = createSeatProfileStore(options.db)
  if (!options.enabled) return { profileStore, profileChanged: () => {} }

  const hookPaths = options.hookPaths ?? defaultHookInstallPaths()
  try {
    const report = installSeatIdentityHooks(hookPaths)
    options.logger.info('seat_identity_hooks', { ...report })
  } catch (error) {
    options.logger.warn('seat_identity_hooks_failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  const sync = createSeatIdentitySync({
    runTmux: options.runTmux,
    managedSession: options.managedSession,
    systemUser: options.systemUser,
    slotStore: options.slotStore,
    profileStore,
    helperPath: seatIdentityCommand(hookPaths.scriptPath),
    logger: options.logger,
  })
  sync.start(SYNC_INTERVAL_MS)

  return {
    profileStore,
    profileChanged: (systemUser) => {
      if (systemUser === options.systemUser) void sync.reconcile()
    },
  }
}
