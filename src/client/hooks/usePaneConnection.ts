/**
 * usePaneConnection.ts - Dedicated WebSocket for one multi-terminal pane.
 * The server binds one terminal to each socket, so panes cannot share one.
 */
import { useEffect, useMemo, useState } from 'react'
import type { SendClientMessage } from '@shared/types'
import type { ConnectionStatus } from '../stores/sessionStore'
import { WebSocketManager } from './useWebSocket'

export function usePaneConnection() {
  const manager = useMemo(() => new WebSocketManager(), [])
  const [state, setState] = useState<{ status: ConnectionStatus; epoch: number }>({
    status: 'connecting',
    epoch: 0,
  })

  useEffect(() => {
    const unsubscribe = manager.subscribeStatus((status, _error, epoch) => setState({ status, epoch }))
    manager.connect()
    manager.startLifecycleListeners()
    return () => {
      unsubscribe()
      manager.stopLifecycleListeners()
      manager.disconnect()
    }
  }, [manager])

  const sendMessage = useMemo<SendClientMessage>(() => (message) => { void manager.send(message) }, [manager])
  const subscribe = useMemo(() => manager.subscribe.bind(manager), [manager])

  return { connectionStatus: state.status, connectionEpoch: state.epoch, sendMessage, subscribe }
}
