/**
 * usePaneConnection.ts - One pane's terminal on the page's shared connection.
 * Each pane is a channel on the main socket rather than a socket of its own:
 * proxies and browsers queue extra sockets to one server, which left panes
 * blank for minutes after a reconnect.
 */
import { useEffect, useMemo, useState } from 'react'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'
import { sendOnSharedConnection, subscribeToChannel } from './useWebSocket'

let channelCount = 0

/** Unique within the page; the server keeps each channel's terminal apart. */
export function createChannelName(): string {
  channelCount += 1
  return `pane-${channelCount.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function usePaneConnection() {
  const [channel] = useState(createChannelName)
  const connectionStatus = useSessionStore((state) => state.connectionStatus)
  const connectionEpoch = useSessionStore((state) => state.connectionEpoch)

  // The server frees the pane's terminal; after a reconnect it starts with none.
  useEffect(() => () => {
    sendOnSharedConnection({ type: 'terminal-channel-close', channel })
  }, [channel])

  const sendMessage = useMemo<SendClientMessage>(
    () => (message) => { sendOnSharedConnection({ ...message, channel }) },
    [channel]
  )
  const subscribe = useMemo(
    () => (listener: (message: ServerMessage) => void) => subscribeToChannel(channel, listener),
    [channel]
  )

  return { connectionStatus, connectionEpoch, sendMessage, subscribe }
}
