/**
 * workspaceStore.ts - Desktop workspace view, sidebar state and terminal panes.
 * `panes` holds only placed sessions; the layout is derived from its length.
 */
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'
import { MAX_PANES } from '../lib/tiling'

export type WorkspaceView = 'board' | 'multi' | 'single'

interface WorkspaceState {
  view: WorkspaceView
  panes: string[]
  sidebarCollapsed: boolean
  filePanelOpen: boolean
  /** Pane filling the grid area, with the others kept alive behind it. */
  maximizedPane: string | null
  mobileBoardOpen: boolean
  setView: (view: WorkspaceView) => void
  toggleSidebar: () => void
  toggleFilePanel: () => void
  toggleMaximizedPane: (sessionId: string) => void
  /** Appends a pane. Returns false when the grid is full. */
  addSession: (sessionId: string) => boolean
  /** Inserts next to a pane, moving the session if it is already placed. */
  insertSession: (sessionId: string, targetId: string, side: 'before' | 'after') => boolean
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
      maximizedPane: null,
      mobileBoardOpen: false,
      setView: (view) => set({ view }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      toggleFilePanel: () => set((state) => ({ filePanelOpen: !state.filePanelOpen })),
      toggleMaximizedPane: (sessionId) =>
        set((state) => ({ maximizedPane: state.maximizedPane === sessionId ? null : sessionId })),
      addSession: (sessionId) => {
        const { panes } = get()
        if (panes.includes(sessionId)) return true
        if (panes.length >= MAX_PANES) return false
        set({ panes: [...panes, sessionId] })
        return true
      },
      insertSession: (sessionId, targetId, side) => {
        const { panes } = get()
        if (sessionId === targetId || !panes.includes(targetId)) return false
        if (!panes.includes(sessionId) && panes.length >= MAX_PANES) return false
        const next = panes.filter((id) => id !== sessionId)
        next.splice(next.indexOf(targetId) + (side === 'after' ? 1 : 0), 0, sessionId)
        set({ panes: next })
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
        set((state) => ({
          panes: state.panes.filter((id) => id !== sessionId),
          maximizedPane: state.maximizedPane === sessionId ? null : state.maximizedPane,
        })),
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
      partialize: ({ view, panes, sidebarCollapsed, filePanelOpen }) => ({ view, panes, sidebarCollapsed, filePanelOpen }),
      // v0 stored fixed slots with nulls for the empty ones.
      migrate: (persisted, version) => {
        if (version >= 1) return persisted
        const old = persisted as { view?: WorkspaceView; slots?: Array<string | null> }
        return {
          view: old.view ?? 'single',
          panes: (old.slots ?? []).filter((id): id is string => Boolean(id)).slice(0, MAX_PANES),
          sidebarCollapsed: false,
        }
      },
    }
  )
)
