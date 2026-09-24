import { describe, expect, test } from 'bun:test'
import { CompletionEventBroker } from '../completionEventBroker'
import { DEFAULT_SLOT_ID } from '../../shared/slots'
import type { Session } from '../../shared/types'

describe('CompletionEventBroker with slots', () => {
  const session = (overrides?: Partial<Session>): Session => ({
    id: 'test-session',
    name: 'test',
    tmuxWindow: 'agentboard:0',
    projectPath: '/tmp',
    status: 'working',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'external',
    ...overrides,
  })

  describe('event slot field', () => {
    test('events carry slot from session.slot', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's12345678' }), 'alice')

      const feed = broker.read('alice', 0)
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].slot).toBe('s12345678')
    })

    test('events carry "default" slot when session.slot is undefined', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: undefined }), 'alice')

      const feed = broker.read('alice', 0)
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].slot).toBe(DEFAULT_SLOT_ID)
    })

    test('events carry "default" slot when session does not have slot', () => {
      const broker = new CompletionEventBroker()
      const sessionObj = session({ id: 'session-1' })
      delete (sessionObj as any).slot
      broker.recordCompletion(sessionObj, 'alice')

      const feed = broker.read('alice', 0)
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].slot).toBe(DEFAULT_SLOT_ID)
    })
  })

  describe('read(systemUser, after, slot)', () => {
    test('without slot parameter, returns events from all slots', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')
      broker.recordCompletion(session({ id: 'session-2', slot: 's22222222' }), 'alice')
      broker.recordCompletion(session({ id: 'session-3', slot: undefined }), 'alice')

      const feed = broker.read('alice', 0)
      expect(feed.events).toHaveLength(3)
    })

    test('with slot parameter, returns only events from that slot', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')
      broker.recordCompletion(session({ id: 'session-2', slot: 's22222222' }), 'alice')
      broker.recordCompletion(session({ id: 'session-3', slot: 's11111111' }), 'alice')

      const feed = broker.read('alice', 0, 's11111111')
      expect(feed.events).toHaveLength(2)
      expect(feed.events.every(e => e.slot === 's11111111')).toBe(true)
    })

    test('with slot="default", returns only default slot events', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')
      broker.recordCompletion(session({ id: 'session-2', slot: undefined }), 'alice')
      const session3 = session({ id: 'session-3' })
      delete (session3 as any).slot
      broker.recordCompletion(session3, 'alice')

      const feed = broker.read('alice', 0, DEFAULT_SLOT_ID)
      expect(feed.events).toHaveLength(2)
      expect(feed.events.every(e => e.slot === DEFAULT_SLOT_ID)).toBe(true)
    })

    test('filters by both systemUser and slot', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')
      broker.recordCompletion(session({ id: 'session-2', slot: 's11111111' }), 'bob')
      broker.recordCompletion(session({ id: 'session-3', slot: 's22222222' }), 'alice')

      const feed = broker.read('alice', 0, 's11111111')
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].systemUser).toBe('alice')
      expect(feed.events[0].slot).toBe('s11111111')
    })

    test('slot filter respects after cursor', () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')
      broker.recordCompletion(session({ id: 'session-2', slot: 's11111111' }), 'alice')
      broker.recordCompletion(session({ id: 'session-3', slot: 's11111111' }), 'alice')

      const feed = broker.read('alice', 1, 's11111111')
      expect(feed.events).toHaveLength(2)
    })
  })

  describe('wait(systemUser, after, signal, timeoutMs, slot)', () => {
    test('resolves immediately with matching slot event', async () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')

      const promise = broker.wait('alice', 0, undefined, 1000, 's11111111')
      const feed = await promise
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].slot).toBe('s11111111')
    })

    test('resolves immediately with unfiltered event when no slot specified', async () => {
      const broker = new CompletionEventBroker()
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'alice')

      const promise = broker.wait('alice', 0, undefined, 1000)
      const feed = await promise
      expect(feed.events).toHaveLength(1)
    })

    test('waits for event matching slot', async () => {
      const broker = new CompletionEventBroker()

      // Start wait for specific slot
      const promise = broker.wait('alice', 0, undefined, 5000, 's11111111')

      // Record event in different slot (should not wake waiter)
      broker.recordCompletion(session({ id: 'session-1', slot: 's22222222' }), 'alice')

      // Record event in matching slot (should wake waiter)
      broker.recordCompletion(session({ id: 'session-2', slot: 's11111111' }), 'alice')

      const feed = await promise
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].slot).toBe('s11111111')
      expect(feed.events[0].sessionId).toBe('session-2')
    })

    test('ignores events from different systemUser even if slot matches', async () => {
      const broker = new CompletionEventBroker()

      const promise = broker.wait('alice', 0, undefined, 100, 's11111111')

      // Record event for different user with same slot
      broker.recordCompletion(session({ id: 'session-1', slot: 's11111111' }), 'bob')

      // Timeout and resolve with no events
      const feed = await promise
      expect(feed.events).toHaveLength(0)
    })

    test('waits for default slot events when slot=default', async () => {
      const broker = new CompletionEventBroker()

      const promise = broker.wait('alice', 0, undefined, 5000, DEFAULT_SLOT_ID)

      // Record event without slot (defaults to default slot)
      broker.recordCompletion(session({ id: 'session-1', slot: undefined }), 'alice')

      const feed = await promise
      expect(feed.events).toHaveLength(1)
      expect(feed.events[0].slot).toBe(DEFAULT_SLOT_ID)
    })

    test('times out without slot match', async () => {
      const broker = new CompletionEventBroker()

      const startTime = Date.now()
      const promise = broker.wait('alice', 0, undefined, 100, 's11111111')

      // Record event in different slot
      broker.recordCompletion(session({ id: 'session-1', slot: 's22222222' }), 'alice')

      const feed = await promise
      const elapsed = Date.now() - startTime
      expect(feed.events).toHaveLength(0)
      expect(elapsed).toBeGreaterThanOrEqual(100)
    })
  })
})
