/**
 * pinnedPromptStore.ts - Whether the prompt pinned to a chat's top is collapsed to
 * its button. One choice for every chat, kept per browser.
 */
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'

interface PinnedPromptState {
  collapsed: boolean
  setCollapsed: (collapsed: boolean) => void
}

export const usePinnedPromptStore = create<PinnedPromptState>()(
  persist(
    (set) => ({
      collapsed: false,
      setCollapsed: (collapsed) => set({ collapsed }),
    }),
    { name: 'agentboard-pinned-prompt', storage: createJSONStorage(() => safeStorage) }
  )
)
