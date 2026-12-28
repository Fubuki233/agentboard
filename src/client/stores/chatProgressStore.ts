/**
 * chatProgressStore.ts - Barkeep progress shared by the bar above the composer
 * and the ring inside it: whether the bar is collapsed (kept per browser), and
 * each chat's latest progress snapshot (memory only).
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ChatProgressSnapshot } from '@shared/chatProgress'

interface ChatProgressState {
  collapsed: boolean
  snapshots: Record<string, ChatProgressSnapshot>
  setCollapsed: (collapsed: boolean) => void
  setSnapshot: (chatId: string, snapshot: ChatProgressSnapshot) => void
}

export const useChatProgressStore = create<ChatProgressState>()(
  persist(
    (set) => ({
      collapsed: false,
      snapshots: {},
      setCollapsed: (collapsed) => set({ collapsed }),
      setSnapshot: (chatId, snapshot) =>
        set((state) => ({ snapshots: { ...state.snapshots, [chatId]: snapshot } })),
    }),
    {
      name: 'agentboard-chat-progress',
      partialize: (state) => ({ collapsed: state.collapsed }),
    }
  )
)
