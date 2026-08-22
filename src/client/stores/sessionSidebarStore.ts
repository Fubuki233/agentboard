import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'

export const DEFAULT_SYSTEM_USER_KEY = '__default__'

export interface SessionSidebarPreferences {
  pinnedSessionIds: string[]
  hiddenSessionIds: string[]
  hiddenExpanded: boolean
}

interface SessionSidebarState {
  preferencesBySystemUser: Record<string, SessionSidebarPreferences>
  togglePinnedSession: (systemUser: string | null | undefined, sessionId: string) => void
  setSessionHidden: (
    systemUser: string | null | undefined,
    sessionId: string,
    hidden: boolean
  ) => void
  setHiddenExpanded: (systemUser: string | null | undefined, expanded: boolean) => void
  pruneMissingSessions: (
    systemUser: string | null | undefined,
    activeSessionIds: string[]
  ) => void
}

const DEFAULT_PREFERENCES: SessionSidebarPreferences = {
  pinnedSessionIds: [],
  hiddenSessionIds: [],
  hiddenExpanded: false,
}

export function getSystemUserKey(systemUser: string | null | undefined): string {
  return systemUser?.trim() || DEFAULT_SYSTEM_USER_KEY
}

export function normalizeSessionSidebarPreferences(
  value: unknown
): SessionSidebarPreferences {
  if (!value || typeof value !== 'object') return DEFAULT_PREFERENCES
  const candidate = value as Partial<SessionSidebarPreferences>
  const pinnedSessionIds = Array.isArray(candidate.pinnedSessionIds)
    ? candidate.pinnedSessionIds.filter((id): id is string => typeof id === 'string')
    : []
  const hiddenSessionIds = Array.isArray(candidate.hiddenSessionIds)
    ? candidate.hiddenSessionIds.filter((id): id is string => typeof id === 'string')
    : []
  return {
    pinnedSessionIds: [...new Set(pinnedSessionIds)],
    hiddenSessionIds: [...new Set(hiddenSessionIds)],
    hiddenExpanded: candidate.hiddenExpanded === true,
  }
}

function getPreferences(
  preferencesBySystemUser: Record<string, SessionSidebarPreferences>,
  systemUser: string | null | undefined
): SessionSidebarPreferences {
  return normalizeSessionSidebarPreferences(
    preferencesBySystemUser[getSystemUserKey(systemUser)]
  )
}

export const useSessionSidebarStore = create<SessionSidebarState>()(
  persist(
    (set) => ({
      preferencesBySystemUser: {},
      togglePinnedSession: (systemUser, sessionId) => set((state) => {
        const key = getSystemUserKey(systemUser)
        const current = getPreferences(state.preferencesBySystemUser, systemUser)
        const isPinned = current.pinnedSessionIds.includes(sessionId)
        return {
          preferencesBySystemUser: {
            ...state.preferencesBySystemUser,
            [key]: {
              ...current,
              pinnedSessionIds: isPinned
                ? current.pinnedSessionIds.filter((id) => id !== sessionId)
                : [...current.pinnedSessionIds, sessionId],
            },
          },
        }
      }),
      setSessionHidden: (systemUser, sessionId, hidden) => set((state) => {
        const key = getSystemUserKey(systemUser)
        const current = getPreferences(state.preferencesBySystemUser, systemUser)
        const hiddenSessionIds = hidden
          ? current.hiddenSessionIds.includes(sessionId)
            ? current.hiddenSessionIds
            : [...current.hiddenSessionIds, sessionId]
          : current.hiddenSessionIds.filter((id) => id !== sessionId)
        return {
          preferencesBySystemUser: {
            ...state.preferencesBySystemUser,
            [key]: {
              ...current,
              hiddenSessionIds,
              hiddenExpanded: hidden ? true : current.hiddenExpanded,
            },
          },
        }
      }),
      setHiddenExpanded: (systemUser, expanded) => set((state) => {
        const key = getSystemUserKey(systemUser)
        const current = getPreferences(state.preferencesBySystemUser, systemUser)
        return {
          preferencesBySystemUser: {
            ...state.preferencesBySystemUser,
            [key]: { ...current, hiddenExpanded: expanded },
          },
        }
      }),
      pruneMissingSessions: (systemUser, activeSessionIds) => set((state) => {
        const key = getSystemUserKey(systemUser)
        const existing = state.preferencesBySystemUser[key]
        if (!existing) return state
        const current = normalizeSessionSidebarPreferences(existing)
        const activeIds = new Set(activeSessionIds)
        const pinnedSessionIds = current.pinnedSessionIds.filter((id) => activeIds.has(id))
        // Hidden is an explicit, durable user preference. A session can be absent
        // from an initial/reconnecting snapshot and appear again on the next poll,
        // so pruning hidden IDs here makes refreshes and sign-ins reset Hide.
        if (pinnedSessionIds.length === current.pinnedSessionIds.length) {
          return state
        }
        return {
          preferencesBySystemUser: {
            ...state.preferencesBySystemUser,
            [key]: { ...current, pinnedSessionIds },
          },
        }
      }),
    }),
    {
      name: 'agentboard-session-sidebar',
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      migrate: (persistedState: unknown) => {
        const candidate = persistedState as Partial<SessionSidebarState> | null
        const rawPreferences = candidate?.preferencesBySystemUser
        if (!rawPreferences || typeof rawPreferences !== 'object') {
          return { preferencesBySystemUser: {} }
        }
        return {
          preferencesBySystemUser: Object.fromEntries(
            Object.entries(rawPreferences).map(([key, value]) => [
              key,
              normalizeSessionSidebarPreferences(value),
            ])
          ),
        }
      },
      partialize: (state) => ({
        preferencesBySystemUser: state.preferencesBySystemUser,
      }),
    }
  )
)

export { DEFAULT_PREFERENCES }
