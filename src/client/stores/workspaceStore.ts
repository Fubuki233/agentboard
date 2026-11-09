/**
 * workspaceStore.ts - Desktop workspace view, sidebar state and terminal panes.
 * `panes` says which sessions are shown; `dockLayout` is how Dockview arranged them.
 */
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'

export type WorkspaceView = 'board' | 'multi' | 'single'

export const MAX_PANES = 9

interface WorkspaceState {
  view: WorkspaceView
  panes: string[]
  sidebarCollapsed: boolean
  filePanelOpen: boolean
  /** Serialized Dockview layout, restored when the view opens. */
  dockLayout: unknown
  mobileBoardOpen: boolean
  setView: (view: WorkspaceView) => void
  toggleSidebar: () => void
  toggleFilePanel: () => void
  setDockLayout: (layout: unknown) => void
  /** Appends a pane. Returns false when the grid is full. */
  addSession: (sessionId: string) => boolean
  /** Takes a pane's place; a session already placed swaps with it. */
  replaceSession: (sessionId: string, targetId: string) => boolean
  removeSession: (sessionId: string) => void
  pruneSessions: (validIds: ReadonlySet<string>) => void
  setMobileBoardOpen: (open: boolean) => void
}

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      view: 'single',
      panes: [],
      sidebarCollapsed: false,
      filePanelOpen: false,
      dockLayout: null,
      mobileBoardOpen: false,
      setView: (view) => set({ view }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      toggleFilePanel: () => set((state) => ({ filePanelOpen: !state.filePanelOpen })),
      setDockLayout: (dockLayout) => set({ dockLayout }),
      addSession: (sessionId) => {
        const { panes } = get()
        if (panes.includes(sessionId)) return true
        if (panes.length >= MAX_PANES) return false
        set({ panes: [...panes, sessionId] })
        return true
      },
      replaceSession: (sessionId, targetId) => {
        const { panes } = get()
        const target = panes.indexOf(targetId)
        if (sessionId === targetId || target === -1) return false
        const next = [...panes]
        const current = next.indexOf(sessionId)
        if (current !== -1) next[current] = targetId
        next[target] = sessionId
        set({ panes: next })
        return true
      },
      removeSession: (sessionId) =>
        set((state) => ({ panes: state.panes.filter((id) => id !== sessionId) })),
      pruneSessions: (validIds) =>
        set((state) =>
          state.panes.every((id) => validIds.has(id))
            ? state
            : { panes: state.panes.filter((id) => validIds.has(id)) }
        ),
      setMobileBoardOpen: (mobileBoardOpen) => set({ mobileBoardOpen }),
    }),
    {
      name: 'agentboard-workspace',
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      partialize: ({ view, panes, sidebarCollapsed, filePanelOpen, dockLayout }) => ({
        view,
        panes,
        sidebarCollapsed,
        filePanelOpen,
        dockLayout,
      }),
      // v0 stored fixed slots with nulls for the empty ones.
      migrate: (persisted, version) => {
        if (version >= 1) return persisted
        const old = persisted as { view?: WorkspaceView; slots?: Array<string | null> }
        return {
          view: old.view ?? 'single',
          panes: (old.slots ?? []).filter((id): id is string => Boolean(id)).slice(0, MAX_PANES),
          sidebarCollapsed: false,
          filePanelOpen: false,
          dockLayout: null,
        }
      },
    }
  )
)
