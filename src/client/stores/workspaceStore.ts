/**
 * workspaceStore.ts - Desktop workspace view and the multi-terminal grid.
 * The grid is fixed-size slots, so an empty slot keeps its position.
 */
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'

export type WorkspaceView = 'board' | 'multi' | 'single'
export type GridLayout = '1x2' | '2x2' | '3x2'

export const GRID_LAYOUTS: Record<GridLayout, { columns: number; rows: number }> = {
  '1x2': { columns: 2, rows: 1 },
  '2x2': { columns: 2, rows: 2 },
  '3x2': { columns: 3, rows: 2 },
}

export const gridCapacity = (layout: GridLayout) =>
  GRID_LAYOUTS[layout].columns * GRID_LAYOUTS[layout].rows

interface WorkspaceState {
  view: WorkspaceView
  layout: GridLayout
  slots: Array<string | null>
  mobileBoardOpen: boolean
  setView: (view: WorkspaceView) => void
  setLayout: (layout: GridLayout) => void
  /** Without a slot, uses the first empty one. Returns false when the grid is full. */
  placeSession: (sessionId: string, slot?: number) => boolean
  removeSession: (sessionId: string) => void
  pruneSessions: (validIds: ReadonlySet<string>) => void
  setMobileBoardOpen: (open: boolean) => void
}

const emptySlots = (layout: GridLayout) => Array<string | null>(gridCapacity(layout)).fill(null)

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      view: 'single',
      layout: '2x2',
      slots: emptySlots('2x2'),
      mobileBoardOpen: false,
      setView: (view) => set({ view }),
      setLayout: (layout) =>
        set((state) => {
          const kept = state.slots.filter((id): id is string => id !== null).slice(0, gridCapacity(layout))
          return { layout, slots: [...kept, ...emptySlots(layout)].slice(0, gridCapacity(layout)) }
        }),
      placeSession: (sessionId, slot) => {
        const slots = [...get().slots]
        const current = slots.indexOf(sessionId)
        if (slot === undefined) {
          if (current !== -1) return true
          const empty = slots.indexOf(null)
          if (empty === -1) return false
          slots[empty] = sessionId
          set({ slots })
          return true
        }
        if (slot < 0 || slot >= slots.length) return false
        // Moving onto an occupied slot swaps, so a drag never loses a pane.
        if (current !== -1) slots[current] = slots[slot]
        slots[slot] = sessionId
        set({ slots })
        return true
      },
      removeSession: (sessionId) =>
        set((state) => ({ slots: state.slots.map((id) => (id === sessionId ? null : id)) })),
      pruneSessions: (validIds) =>
        set((state) => {
          if (state.slots.every((id) => id === null || validIds.has(id))) return state
          return { slots: state.slots.map((id) => (id && validIds.has(id) ? id : null)) }
        }),
      setMobileBoardOpen: (mobileBoardOpen) => set({ mobileBoardOpen }),
    }),
    {
      name: 'agentboard-workspace',
      storage: createJSONStorage(() => safeStorage),
      partialize: ({ view, layout, slots }) => ({ view, layout, slots }),
    }
  )
)
