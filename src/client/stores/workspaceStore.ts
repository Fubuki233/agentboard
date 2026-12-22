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

/** A port preview tab to open inside the desktop workspace. */
export interface PortPreviewRequest {
  port: number
  nextPath?: string
  nonce: number
}

/** An ACP chat tab to open or focus inside the desktop workspace. */
export interface ChatOpenRequest {
  chatId: string
  /** Takes the place of the new-session tab it was opened from. */
  replaceNewSession?: boolean
  nonce: number
}

/** The new-session tab to open or focus; `cwd` is the folder it starts in. */
export interface NewSessionRequest {
  cwd?: string
  nonce: number
}

/** A tmux terminal tab to open or focus inside Dockview. */
export interface TerminalTabRequest {
  sessionId: string
  nonce: number
}

export const DEFAULT_BOTTOM_TERMINAL_HEIGHT = 280
export const MIN_BOTTOM_TERMINAL_HEIGHT = 140
export const MAX_BOTTOM_TERMINAL_HEIGHT = 720

export function clampBottomTerminalHeight(height: number): number {
  if (!Number.isFinite(height)) return DEFAULT_BOTTOM_TERMINAL_HEIGHT
  return Math.max(MIN_BOTTOM_TERMINAL_HEIGHT, Math.min(MAX_BOTTOM_TERMINAL_HEIGHT, Math.round(height)))
}

function nextActiveBottomId(remaining: readonly string[], currentActive: string | null): string | null {
  if (remaining.length === 0) return null
  if (currentActive && remaining.includes(currentActive)) return currentActive
  return remaining[remaining.length - 1] ?? null
}

interface WorkspaceState {
  view: WorkspaceView
  panes: string[]
  sidebarCollapsed: boolean
  filePanelOpen: boolean
  portsPanelOpen: boolean
  /** VS Code-style integrated bottom terminal panel state. */
  bottomTerminalOpen: boolean
  bottomTerminalHeight: number
  bottomTerminalMaximized: boolean
  /** Tmux session IDs docked in the bottom terminal panel (mutually exclusive with Dockview panes). */
  bottomTerminalIds: string[]
  activeBottomTerminalId: string | null
  /** Serialized Dockview layout, restored when the view opens. */
  dockLayout: unknown
  mobileBoardOpen: boolean
  /** Session whose preview tab should become permanent. */
  pinRequest: string | null
  /** Pane to highlight; the nonce repeats the effect for repeat clicks. */
  flashRequest: { id: string; nonce: number } | null
  fileRequest: FileOpenRequest | null
  previewRequest: PortPreviewRequest | null
  chatRequest: ChatOpenRequest | null
  newSessionRequest: NewSessionRequest | null
  /** Nonce incremented when the new-session tab has done its job and should close. */
  newSessionCloseNonce: number
  tabTerminalRequest: TerminalTabRequest | null
  /** Nonce incremented when the user clicks the top-bar Ports button to focus the Ports tab. */
  portsFocusNonce: number
  /** The explorer tab should come to the front of its group. */
  filePanelFocusRequest: boolean
  /** The explorer is open but another tab of its group (Ports) is in front of it. */
  filePanelCovered: boolean
  /** True while the desktop workspace is mounted and can show file/preview tabs. */
  fileTabsAvailable: boolean
  setView: (view: WorkspaceView) => void
  toggleSidebar: () => void
  toggleFilePanel: () => void
  setFilePanelOpen: (open: boolean) => void
  showFilePanel: () => void
  clearFilePanelFocusRequest: () => void
  setFilePanelCovered: (covered: boolean) => void
  togglePortsPanel: () => void
  setPortsPanelOpen: (open: boolean) => void
  focusPortsPanel: () => void
  setBottomTerminalOpen: (open: boolean) => void
  toggleBottomTerminal: () => void
  setBottomTerminalHeight: (height: number) => void
  toggleBottomTerminalMaximized: () => void
  openBottomTerminal: (sessionId: string) => void
  closeBottomTerminal: (sessionId: string) => void
  setActiveBottomTerminal: (sessionId: string | null) => void
  moveTerminalToBottom: (sessionId: string) => void
  moveTerminalToTab: (sessionId: string) => void
  clearTabTerminalRequest: () => void
  setDockLayout: (layout: unknown) => void
  /** Appends a pane. Returns false when the grid is full. */
  addSession: (sessionId: string) => boolean
  setPanes: (panes: string[]) => void
  requestPin: (sessionId: string | null) => void
  requestFlash: (panelId: string) => void
  openFile: (request: Omit<FileOpenRequest, 'nonce'>) => void
  clearFileRequest: () => void
  openPortPreview: (port: number, nextPath?: string) => void
  clearPreviewRequest: () => void
  openChat: (chatId: string, options?: { replaceNewSession?: boolean }) => void
  clearChatRequest: () => void
  openNewSession: (cwd?: string) => void
  clearNewSessionRequest: () => void
  closeNewSession: () => void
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
      portsPanelOpen: false,
      bottomTerminalOpen: false,
      bottomTerminalHeight: DEFAULT_BOTTOM_TERMINAL_HEIGHT,
      bottomTerminalMaximized: false,
      bottomTerminalIds: [],
      activeBottomTerminalId: null,
      dockLayout: null,
      mobileBoardOpen: false,
      pinRequest: null,
      flashRequest: null,
      fileRequest: null,
      previewRequest: null,
      chatRequest: null,
      newSessionRequest: null,
      newSessionCloseNonce: 0,
      tabTerminalRequest: null,
      portsFocusNonce: 0,
      filePanelFocusRequest: false,
      filePanelCovered: false,
      fileTabsAvailable: false,
      setView: (view) => set({ view }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      // A covered explorer looks closed, so the toggle brings it forward instead of removing it.
      toggleFilePanel: () =>
        set((state) =>
          state.filePanelOpen && !state.filePanelCovered
            ? { filePanelOpen: false }
            : { filePanelOpen: true, filePanelFocusRequest: true }
        ),
      showFilePanel: () => set({ filePanelOpen: true, filePanelFocusRequest: true }),
      clearFilePanelFocusRequest: () => set({ filePanelFocusRequest: false }),
      setFilePanelCovered: (filePanelCovered) => set({ filePanelCovered }),
      setFilePanelOpen: (filePanelOpen) => set((state) => state.filePanelOpen === filePanelOpen ? state : { filePanelOpen }),
      togglePortsPanel: () => set((state) => ({ portsPanelOpen: !state.portsPanelOpen })),
      setPortsPanelOpen: (portsPanelOpen) => set((state) => state.portsPanelOpen === portsPanelOpen ? state : { portsPanelOpen }),
      focusPortsPanel: () =>
        set((state) => ({
          view: 'terminal',
          filePanelOpen: true,
          portsPanelOpen: true,
          portsFocusNonce: state.portsFocusNonce + 1,
        })),
      setBottomTerminalOpen: (bottomTerminalOpen) =>
        set((state) => ({
          bottomTerminalOpen,
          bottomTerminalMaximized: bottomTerminalOpen ? state.bottomTerminalMaximized : false,
          activeBottomTerminalId: bottomTerminalOpen
            ? nextActiveBottomId(state.bottomTerminalIds, state.activeBottomTerminalId)
            : state.activeBottomTerminalId,
        })),
      toggleBottomTerminal: () =>
        set((state) => {
          const nextOpen = !state.bottomTerminalOpen
          return {
            bottomTerminalOpen: nextOpen,
            bottomTerminalMaximized: nextOpen ? state.bottomTerminalMaximized : false,
            activeBottomTerminalId: nextOpen
              ? nextActiveBottomId(state.bottomTerminalIds, state.activeBottomTerminalId)
              : state.activeBottomTerminalId,
          }
        }),
      setBottomTerminalHeight: (height) =>
        set({ bottomTerminalHeight: clampBottomTerminalHeight(height) }),
      toggleBottomTerminalMaximized: () =>
        set((state) => ({ bottomTerminalMaximized: !state.bottomTerminalMaximized })),
      openBottomTerminal: (sessionId) =>
        set((state) => {
          const bottomTerminalIds = state.bottomTerminalIds.includes(sessionId)
            ? state.bottomTerminalIds
            : [...state.bottomTerminalIds, sessionId]
          const panes = state.panes.includes(sessionId)
            ? state.panes.filter((id) => id !== sessionId)
            : state.panes
          return {
            panes,
            bottomTerminalIds,
            activeBottomTerminalId: sessionId,
            bottomTerminalOpen: true,
          }
        }),
      closeBottomTerminal: (sessionId) =>
        set((state) => {
          const bottomTerminalIds = state.bottomTerminalIds.filter((id) => id !== sessionId)
          const activeBottomTerminalId = nextActiveBottomId(bottomTerminalIds, state.activeBottomTerminalId === sessionId ? null : state.activeBottomTerminalId)
          return {
            bottomTerminalIds,
            activeBottomTerminalId,
            bottomTerminalOpen: bottomTerminalIds.length > 0 ? state.bottomTerminalOpen : false,
            bottomTerminalMaximized: bottomTerminalIds.length > 0 ? state.bottomTerminalMaximized : false,
          }
        }),
      setActiveBottomTerminal: (sessionId) =>
        set((state) => ({
          activeBottomTerminalId: sessionId,
          bottomTerminalOpen: sessionId !== null ? true : state.bottomTerminalOpen,
        })),
      moveTerminalToBottom: (sessionId) => {
        get().openBottomTerminal(sessionId)
      },
      moveTerminalToTab: (sessionId) =>
        set((state) => {
          const bottomTerminalIds = state.bottomTerminalIds.filter((id) => id !== sessionId)
          const activeBottomTerminalId = nextActiveBottomId(
            bottomTerminalIds,
            state.activeBottomTerminalId === sessionId ? null : state.activeBottomTerminalId
          )
          return {
            view: 'terminal',
            bottomTerminalIds,
            activeBottomTerminalId,
            bottomTerminalOpen: bottomTerminalIds.length > 0 ? state.bottomTerminalOpen : false,
            bottomTerminalMaximized: bottomTerminalIds.length > 0 ? state.bottomTerminalMaximized : false,
            tabTerminalRequest: {
              sessionId,
              nonce: (state.tabTerminalRequest?.nonce ?? 0) + 1,
            },
          }
        }),
      clearTabTerminalRequest: () => set({ tabTerminalRequest: null }),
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
      openPortPreview: (port, nextPath) =>
        set((state) => ({
          view: 'terminal',
          previewRequest: { port, nextPath, nonce: (state.previewRequest?.nonce ?? 0) + 1 },
        })),
      clearPreviewRequest: () => set({ previewRequest: null }),
      openChat: (chatId, options) =>
        set((state) => ({
          view: 'terminal',
          chatRequest: {
            chatId,
            ...(options?.replaceNewSession ? { replaceNewSession: true } : {}),
            nonce: (state.chatRequest?.nonce ?? 0) + 1,
          },
        })),
      clearChatRequest: () => set({ chatRequest: null }),
      openNewSession: (cwd) =>
        set((state) => ({
          view: 'terminal',
          newSessionRequest: { cwd, nonce: (state.newSessionRequest?.nonce ?? 0) + 1 },
        })),
      clearNewSessionRequest: () => set({ newSessionRequest: null }),
      closeNewSession: () => set((state) => ({ newSessionCloseNonce: state.newSessionCloseNonce + 1 })),
      setFileTabsAvailable: (fileTabsAvailable) => set({ fileTabsAvailable }),
      requestFlash: (id) => set((state) => ({ flashRequest: { id, nonce: (state.flashRequest?.nonce ?? 0) + 1 } })),
      removeSession: (sessionId) =>
        set((state) => {
          const panes = state.panes.filter((id) => id !== sessionId)
          const bottomTerminalIds = state.bottomTerminalIds.filter((id) => id !== sessionId)
          const activeBottomTerminalId = nextActiveBottomId(
            bottomTerminalIds,
            state.activeBottomTerminalId === sessionId ? null : state.activeBottomTerminalId
          )
          const hasBottomChanged = bottomTerminalIds.length !== state.bottomTerminalIds.length
          return {
            panes,
            bottomTerminalIds,
            activeBottomTerminalId,
            bottomTerminalOpen: hasBottomChanged && bottomTerminalIds.length === 0 ? false : state.bottomTerminalOpen,
            bottomTerminalMaximized: hasBottomChanged && bottomTerminalIds.length === 0 ? false : state.bottomTerminalMaximized,
          }
        }),
      pruneSessions: (validIds) =>
        set((state) => {
          const panes = keepPanes(state.panes, validIds)
          const bottomTerminalIds = state.bottomTerminalIds.filter((id) => validIds.has(id))
          const panesChanged = panes.length !== state.panes.length
          const bottomChanged = bottomTerminalIds.length !== state.bottomTerminalIds.length
          if (!panesChanged && !bottomChanged) return state
          const activeBottomTerminalId = nextActiveBottomId(bottomTerminalIds, state.activeBottomTerminalId)
          return {
            panes,
            bottomTerminalIds,
            activeBottomTerminalId,
            bottomTerminalOpen: bottomChanged && bottomTerminalIds.length === 0 ? false : state.bottomTerminalOpen,
            bottomTerminalMaximized: bottomChanged && bottomTerminalIds.length === 0 ? false : state.bottomTerminalMaximized,
          }
        }),
      setMobileBoardOpen: (mobileBoardOpen) => set({ mobileBoardOpen }),
    }),
    {
      name: 'agentboard-workspace',
      version: 3,
      storage: createJSONStorage(() => safeStorage),
      // Panes and the dock layout belong to one identity; workspaceLayoutScope saves them.
      partialize: ({ view, sidebarCollapsed, filePanelOpen, portsPanelOpen, bottomTerminalOpen, bottomTerminalHeight }) => ({
        view,
        sidebarCollapsed,
        filePanelOpen,
        portsPanelOpen,
        bottomTerminalOpen,
        bottomTerminalHeight,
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
          portsPanelOpen: old.portsPanelOpen ?? false,
          bottomTerminalOpen: version >= 3 ? Boolean(old.bottomTerminalOpen) : false,
          bottomTerminalHeight: clampBottomTerminalHeight(old.bottomTerminalHeight ?? DEFAULT_BOTTOM_TERMINAL_HEIGHT),
        } as Partial<WorkspaceState>
      },
    }
  )
)
