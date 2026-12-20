/**
 * portForwardStore.ts - Live local port forwarding state fed by WebSocket
 * broadcasts and REST mutations.
 */
import { create } from 'zustand'
import type { PortEntry, PortForwardConfig } from '@shared/portForward'

interface PortForwardState {
  ports: PortEntry[]
  config: PortForwardConfig
  hasLoaded: boolean
  loading: boolean
  error: string | null
  /** Ports already seen listening; used to toast newly started agent servers. */
  seenListeningPorts: number[]
  setSnapshot: (ports: PortEntry[], config?: PortForwardConfig) => PortEntry[]
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  reset: () => void
}

const EMPTY_CONFIG: PortForwardConfig = {
  domainMappings: [],
  selfPort: 4040,
}

export const usePortForwardStore = create<PortForwardState>((set, get) => ({
  ports: [],
  config: EMPTY_CONFIG,
  hasLoaded: false,
  loading: false,
  error: null,
  seenListeningPorts: [],

  setSnapshot: (ports, config) => {
    const state = get()
    const previouslySeen = new Set(state.seenListeningPorts)
    const newlyDetected = state.hasLoaded
      ? ports.filter(
          (entry) =>
            entry.listening &&
            (entry.autoForwarded || Boolean(entry.sessionId) || !entry.forwarded) &&
            !previouslySeen.has(entry.port)
        )
      : []

    // Track currently listening ports so restarting a stopped server notifies again.
    const nextSeen = ports.filter((entry) => entry.listening).map((entry) => entry.port)

    set({
      ports,
      ...(config ? { config } : {}),
      hasLoaded: true,
      loading: false,
      error: null,
      seenListeningPorts: nextSeen,
    })
    return newlyDetected
  },

  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error, loading: false }),
  reset: () =>
    set({
      ports: [],
      config: EMPTY_CONFIG,
      hasLoaded: false,
      loading: false,
      error: null,
      seenListeningPorts: [],
    }),
}))
