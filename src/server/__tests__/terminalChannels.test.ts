import { describe, expect, mock, test } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import {
  MAX_CHANNELS_PER_SOCKET,
  channelsOf,
  closeChannel,
  isChannelName,
  openChannel,
  tagWithChannel,
  takeChannels,
} from '../terminalChannels'

type Data = { id: number }

function fakeSocket() {
  const send = mock((_m: unknown) => 1)
  const close = mock(() => {})
  const socket = { send, close, readyState: 1, remoteAddress: 'x' } as unknown as ServerWebSocket<Data>
  return { socket, send, close }
}

describe('isChannelName', () => {
  test('accepts letters, digits, underscore, dash up to 64 chars', () => {
    for (const ok of ['a', 'pane-1_x', 'A9', '-', '_', 'a'.repeat(64)]) {
      expect(isChannelName(ok)).toBe(true)
    }
  })

  test('rejects everything else', () => {
    for (const bad of ['', 'a'.repeat(65), 'a b', 'a.b', 'a/b', 'é', 'a\n', '"x"', 'a"b']) {
      expect(isChannelName(bad)).toBe(false)
    }
    for (const bad of [undefined, null, 1, {}, [], ['a'], true]) {
      expect(isChannelName(bad)).toBe(false)
    }
  })
})

describe('tagWithChannel', () => {
  test('puts channel first and keeps the original fields', () => {
    const original = { type: 'terminal-output', sessionId: 's', data: 'a,b}{"' }
    const tagged = tagWithChannel(JSON.stringify(original), 'x')
    expect(tagged.startsWith('{"channel":"x",')).toBe(true)
    expect(JSON.parse(tagged)).toEqual({ channel: 'x', ...original })
  })

  test('empty object (with or without whitespace) becomes just the channel', () => {
    expect(tagWithChannel('{}', 'x')).toBe('{"channel":"x"}')
    expect(JSON.parse(tagWithChannel('{ }', 'x'))).toEqual({ channel: 'x' })
  })

  test('non-object strings are returned unchanged', () => {
    for (const s of ['[1,2]', '"str"', '12', 'null', '', 'not json']) {
      expect(tagWithChannel(s, 'x')).toBe(s)
    }
  })

  test('nested objects keep their own fields', () => {
    const original = { a: { channel: 'inner' }, b: [1, { c: 2 }] }
    expect(JSON.parse(tagWithChannel(JSON.stringify(original), 'p'))).toEqual({ channel: 'p', ...original })
  })
})

describe('openChannel', () => {
  test('same name returns the same stand-in and creates data once', () => {
    const { socket } = fakeSocket()
    const createData = mock(() => ({ id: 1 }))
    const a = openChannel(socket, 'c1', createData)
    const b = openChannel(socket, 'c1', createData)
    expect(a).not.toBeNull()
    expect(b).toBe(a)
    expect(createData).toHaveBeenCalledTimes(1)
    expect(a!.data).toEqual({ id: 1 })
  })

  test('different names get distinct stand-ins and data', () => {
    const { socket } = fakeSocket()
    let n = 0
    const a = openChannel(socket, 'a', () => ({ id: ++n }))!
    const b = openChannel(socket, 'b', () => ({ id: ++n }))!
    expect(a).not.toBe(b)
    expect(a.data.id).toBe(1)
    expect(b.data.id).toBe(2)
  })

  test('channels of different sockets are independent', () => {
    const one = fakeSocket().socket
    const two = fakeSocket().socket
    const a = openChannel(one, 'same', () => ({ id: 1 }))
    const b = openChannel(two, 'same', () => ({ id: 2 }))
    expect(a).not.toBe(b)
    expect(channelsOf(one)).toHaveLength(1)
    expect(channelsOf(two)).toHaveLength(1)
  })

  test('send tags strings with the channel on the real socket', () => {
    const { socket, send } = fakeSocket()
    const stand = openChannel(socket, 'p1', () => ({ id: 1 }))!
    stand.send(JSON.stringify({ type: 'pong' }))
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toEqual({ channel: 'p1', type: 'pong' })
  })

  test('send passes non-string payloads through untouched', () => {
    const { socket, send } = fakeSocket()
    const stand = openChannel(socket, 'p1', () => ({ id: 1 }))!
    const buf = new Uint8Array([1, 2, 3])
    stand.send(buf)
    expect(send.mock.calls[0]![0]).toBe(buf)
  })

  test('send returns the real socket result', () => {
    const { socket, send } = fakeSocket()
    send.mockImplementation(() => -1)
    const stand = openChannel(socket, 'p1', () => ({ id: 1 }))!
    expect(stand.send('{}')).toBe(-1)
  })

  test('close does not close the real socket; readyState and remoteAddress follow it', () => {
    const { socket, close } = fakeSocket()
    const stand = openChannel(socket, 'p1', () => ({ id: 1 }))!
    stand.close()
    expect(close).not.toHaveBeenCalled()
    expect(stand.remoteAddress).toBe('x')
    expect(stand.readyState).toBe(1)
    ;(socket as unknown as { readyState: number }).readyState = 3
    expect(stand.readyState).toBe(3)
  })

  test('returns null at the channel limit but still serves existing ones', () => {
    const { socket } = fakeSocket()
    expect(MAX_CHANNELS_PER_SOCKET).toBe(32)
    for (let i = 0; i < MAX_CHANNELS_PER_SOCKET; i++) {
      expect(openChannel(socket, `c${i}`, () => ({ id: i }))).not.toBeNull()
    }
    const createData = mock(() => ({ id: -1 }))
    expect(openChannel(socket, 'extra', createData)).toBeNull()
    expect(createData).not.toHaveBeenCalled()
    expect(openChannel(socket, 'c0', createData)).not.toBeNull()
    expect(channelsOf(socket)).toHaveLength(32)
  })

  test('closing a channel frees a slot', () => {
    const { socket } = fakeSocket()
    for (let i = 0; i < MAX_CHANNELS_PER_SOCKET; i++) openChannel(socket, `c${i}`, () => ({ id: i }))
    closeChannel(socket, 'c3')
    expect(openChannel(socket, 'new', () => ({ id: 99 }))).not.toBeNull()
  })
})

describe('closeChannel / takeChannels / channelsOf', () => {
  test('closeChannel removes and returns the stand-in, null when absent', () => {
    const { socket } = fakeSocket()
    const stand = openChannel(socket, 'a', () => ({ id: 1 }))
    expect(closeChannel(socket, 'a')).toBe(stand)
    expect(closeChannel(socket, 'a')).toBeNull()
    expect(closeChannel(socket, 'never')).toBeNull()
    expect(closeChannel(fakeSocket().socket, 'a')).toBeNull()
    expect(channelsOf(socket)).toEqual([])
  })

  test('a reopened channel gets fresh data', () => {
    const { socket } = fakeSocket()
    openChannel(socket, 'a', () => ({ id: 1 }))
    closeChannel(socket, 'a')
    expect(openChannel(socket, 'a', () => ({ id: 2 }))!.data.id).toBe(2)
  })

  test('channelsOf lists without removing', () => {
    const { socket } = fakeSocket()
    const a = openChannel(socket, 'a', () => ({ id: 1 }))!
    const b = openChannel(socket, 'b', () => ({ id: 2 }))!
    expect(channelsOf(socket)).toEqual([a, b])
    expect(channelsOf(socket)).toHaveLength(2)
  })

  test('takeChannels returns all and empties', () => {
    const { socket } = fakeSocket()
    const a = openChannel(socket, 'a', () => ({ id: 1 }))!
    const b = openChannel(socket, 'b', () => ({ id: 2 }))!
    expect(takeChannels(socket)).toEqual([a, b])
    expect(takeChannels(socket)).toEqual([])
    expect(channelsOf(socket)).toEqual([])
  })

  test('takeChannels and channelsOf on an unknown socket are empty', () => {
    const { socket } = fakeSocket()
    expect(takeChannels(socket)).toEqual([])
    expect(channelsOf(socket)).toEqual([])
  })
})
