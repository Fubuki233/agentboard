/**
 * workspaceStore.ts - Desktop workspace view, sidebar state and terminal panes.
 * `panes` mirrors Dockview's open tabs; `dockLayout` is how they are arranged.
 * Both are saved per identity by workspaceLayoutScope, the rest here.
 */
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'
import { MAX_PANES, keepPanes, terminalPaneCount } from '../lib/filePanels'

export type WorkspaceView = 'board' | 'terminal'

export { MAX_PANES }

/** A file to show as a workspace tab; the nonce lets the same file be asked for again. */
export interface FileOpenRequest {
  sessionId: string
  systemUser: string
  path: string
  line?: number
  column?: number
  nonce: number
}

interface WorkspaceState {
  view: WorkspaceView
  panes: string[]
  sidebarCollapsed: boolean
  filePanelOpen: boolean
  /** Serialized Dockview layout, restored when the view opens. */
  dockLayout: unknown
  mobileBoardOpen: boolean
  /** Session whose preview tab should become permanent. */
  pinRequest: string | null
  /** Pane to highlight; the nonce repeats the effect for repeat clicks. */
  flashRequest: { id: string; nonce: number } | null
  fileRequest: FileOpenRequest | null
  /** True while the desktop workspace is mounted and can show file tabs. */
  fileTabsAvailable: boolean
  setView: (view: WorkspaceView) => void
  toggleSidebar: () => void
  toggleFilePanel: () => void
  setFilePanelOpen: (open: boolean) => void
  setDockLayout: (layout: unknown) => void
  /** Appends a pane. Returns false when the grid is full. */
  addSession: (sessionId: string) => boolean
  setPanes: (panes: string[]) => void
  requestPin: (sessionId: string | null) => void
  requestFlash: (panelId: string) => void
  openFile: (request: Omit<FileOpenRequest, 'nonce'>) => void
  clearFileRequest: () => void
  setFileTabsAvailable: (available: boolean) => void
  removeSession: (sessionId: string) => void
  pruneSessions: (validIds: ReadonlySet<string>) => void
  setMobileBoardOpen: (open: boolean) => void
}

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      view: 'terminal',
      panes: [],
      sidebarCollapsed: false,
      filePanelOpen: false,
      dockLayout: null,
      mobileBoardOpen: false,
      pinRequest: null,
      flashRequest: null,
      fileRequest: null,
      fileTabsAvailable: false,
      setView: (view) => set({ view }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      toggleFilePanel: () => set((state) => ({ filePanelOpen: !state.filePanelOpen })),
      setFilePanelOpen: (filePanelOpen) => set((state) => state.filePanelOpen === filePanelOpen ? state : { filePanelOpen }),
      setDockLayout: (dockLayout) => set({ dockLayout }),
      addSession: (sessionId) => {
        const { panes } = get()
        if (panes.includes(sessionId)) return true
        if (terminalPaneCount(panes) >= MAX_PANES) return false
        set({ panes: [...panes, sessionId] })
        return true
      },
      setPanes: (panes) => set({ panes }),
      requestPin: (pinRequest) => set({ pinRequest }),
      openFile: (request) => set((state) => ({ fileRequest: { ...request, nonce: (state.fileRequest?.nonce ?? 0) + 1 } })),
      clearFileRequest: () => set({ fileRequest: null }),
      setFileTabsAvailable: (fileTabsAvailable) => set({ fileTabsAvailable }),
      requestFlash: (id) => set((state) => ({ flashRequest: { id, nonce: (state.flashRequest?.nonce ?? 0) + 1 } })),
      removeSession: (sessionId) =>
        set((state) => ({ panes: state.panes.filter((id) => id !== sessionId) })),
      pruneSessions: (validIds) =>
        set((state) => {
          const panes = keepPanes(state.panes, validIds)
          return panes.length === state.panes.length ? state : { panes }
        }),
      setMobileBoardOpen: (mobileBoardOpen) => set({ mobileBoardOpen }),
    }),
    {
      name: 'agentboard-workspace',
      version: 2,
      storage: createJSONStorage(() => safeStorage),
      // Panes and the dock layout belong to one identity; workspaceLayoutScope saves them.
      partialize: ({ view, sidebarCollapsed, filePanelOpen }) => ({
        view,
        sidebarCollapsed,
        filePanelOpen,
      }),
      // v0 stored fixed slots with nulls; v0 and v1 had separate multi and single views.
      migrate: (persisted, version) => {
        const old = (persisted ?? {}) as Partial<WorkspaceState> & {
          view?: string
          slots?: Array<string | null>
        }
        return {
          ...old,
          view: old.view === 'board' ? 'board' : 'terminal',
          panes: version >= 1 ? old.panes ?? [] : (old.slots ?? []).filter((id): id is string => Boolean(id)).slice(0, MAX_PANES),
          dockLayout: version >= 1 ? old.dockLayout ?? null : null,
          sidebarCollapsed: old.sidebarCollapsed ?? false,
          filePanelOpen: old.filePanelOpen ?? false,
        } as Partial<WorkspaceState>
      },
    }
  )
)
