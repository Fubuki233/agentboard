/**
 * terminalChannels.ts - Several terminals on one browser connection.
 * Each terminal pane is a channel with its own terminal state, named by the
 * messages' `channel` field. To the terminal code a channel looks like a socket
 * of its own; what it sends goes out on the real socket tagged with its name.
 * One connection per page keeps proxies and browsers from queueing pane sockets.
 */
import type { ServerWebSocket } from 'bun'

export const MAX_CHANNELS_PER_SOCKET = 32
const CHANNEL_NAME = /^[A-Za-z0-9_-]{1,64}$/

export function isChannelName(value: unknown): value is string {
  return typeof value === 'string' && CHANNEL_NAME.test(value)
}

/** Adds the channel to a serialized JSON object without parsing it again. */
export function tagWithChannel(json: string, channel: string): string {
  if (!json.startsWith('{')) return json
  const rest = json.slice(1).trimStart()
  return rest.startsWith('}')
    ? `{"channel":${JSON.stringify(channel)}}`
    : `{"channel":${JSON.stringify(channel)},${json.slice(1)}`
}

type Channels<D> = Map<string, ServerWebSocket<D>>
const channelsBySocket = new WeakMap<object, Channels<unknown>>()

function channelsFor<D>(socket: ServerWebSocket<D>): Channels<D> {
  let channels = channelsBySocket.get(socket) as Channels<D> | undefined
  if (!channels) {
    channels = new Map()
    channelsBySocket.set(socket, channels as Channels<unknown>)
  }
  return channels
}

/**
 * The channel's socket stand-in, made on first use. Returns null for a socket
 * that already has its share of channels.
 */
export function openChannel<D>(
  socket: ServerWebSocket<D>,
  channel: string,
  createData: () => D
): ServerWebSocket<D> | null {
  const channels = channelsFor(socket)
  const existing = channels.get(channel)
  if (existing) return existing
  if (channels.size >= MAX_CHANNELS_PER_SOCKET) return null
  const data = createData()
  const stand = {
    data,
    send: (message: string | Bun.BufferSource) =>
      socket.send(typeof message === 'string' ? tagWithChannel(message, channel) : message),
    get remoteAddress() {
      return socket.remoteAddress
    },
    get readyState() {
      return socket.readyState
    },
    // A channel ends with its pane or its socket, never on its own terminal's say.
    close: () => {},
  } as unknown as ServerWebSocket<D>
  channels.set(channel, stand)
  return stand
}

/** Forgets a channel and returns its stand-in so the caller can free its terminal. */
export function closeChannel<D>(socket: ServerWebSocket<D>, channel: string): ServerWebSocket<D> | null {
  const channels = channelsBySocket.get(socket) as Channels<D> | undefined
  const stand = channels?.get(channel) ?? null
  channels?.delete(channel)
  return stand
}

/** Every open channel of a socket, removed from it, for cleanup when it closes. */
export function takeChannels<D>(socket: ServerWebSocket<D>): ServerWebSocket<D>[] {
  const channels = channelsBySocket.get(socket) as Channels<D> | undefined
  if (!channels) return []
  channelsBySocket.delete(socket)
  return Array.from(channels.values())
}

/** The open channels of a socket, left in place. */
export function channelsOf<D>(socket: ServerWebSocket<D>): ServerWebSocket<D>[] {
  const channels = channelsBySocket.get(socket) as Channels<D> | undefined
  return channels ? Array.from(channels.values()) : []
}
