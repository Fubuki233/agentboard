import { describe, expect, test } from 'bun:test'
import { ConnectGate } from '../lib/connectGate'

describe('ConnectGate', () => {
  test('one handshake at a time, the rest in order', () => {
    const gate = new ConnectGate()
    const started: string[] = []
    const a = {}, b = {}, c = {}
    gate.request(a, () => started.push('a'))
    gate.request(b, () => started.push('b'))
    gate.request(c, () => started.push('c'))
    expect(started).toEqual(['a'])
    gate.release(a)
    expect(started).toEqual(['a', 'b'])
    gate.release(b)
    expect(started).toEqual(['a', 'b', 'c'])
    gate.reset()
  })

  test('a queued connection that gives up leaves the queue', () => {
    const gate = new ConnectGate()
    const started: string[] = []
    const a = {}, b = {}, c = {}
    gate.request(a, () => started.push('a'))
    gate.request(b, () => started.push('b'))
    gate.request(c, () => started.push('c'))
    gate.release(b)
    gate.release(a)
    expect(started).toEqual(['a', 'c'])
    expect(gate.waiting).toBe(0)
    gate.reset()
  })

  test('asking again while queued keeps a single place', () => {
    const gate = new ConnectGate()
    const a = {}, b = {}
    gate.request(a, () => {})
    gate.request(b, () => {})
    gate.request(b, () => {})
    expect(gate.waiting).toBe(1)
    gate.reset()
  })

  test('a connection that never reports back is skipped after the hold limit', async () => {
    const gate = new ConnectGate(20)
    const started: string[] = []
    gate.request({}, () => started.push('stuck'))
    gate.request({}, () => started.push('next'))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(started).toEqual(['stuck', 'next'])
    gate.reset()
  })
})
