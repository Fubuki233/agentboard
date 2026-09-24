import { describe, expect, test } from 'bun:test'
import type { Session } from '../../shared/types'
import { CompletionEventBroker } from '../completionEventBroker'

const session: Session = {
  id: 'agentboard:@1',
  name: 'mobile-background',
  tmuxWindow: 'agentboard:@1',
  projectPath: '/workspace/agentboard',
  status: 'working',
  lastActivity: '2026-08-24T00:00:00.000Z',
  createdAt: '2026-08-24T00:00:00.000Z',
  source: 'managed',
  agentType: 'codex',
}

describe('CompletionEventBroker', () => {
  test('records one scoped event for a working-to-waiting transition', () => {
    const broker = new CompletionEventBroker()
    broker.observeSession(session, 'alice')
    broker.observeSession({
      ...session,
      status: 'waiting',
      agentSessionName: 'Background delivery',
      activitySummary: 'The Android listener stayed connected.',
    }, 'alice')
    broker.observeSession({ ...session, status: 'waiting' }, 'alice')

    expect(broker.read('alice', 0)).toEqual({
      cursor: 1,
      events: [{
        id: 1,
        kind: 'completion',
        sessionId: session.id,
        systemUser: 'alice',
        slot: 'default',
        title: 'Background delivery',
        body: 'The Android listener stayed connected.',
      }],
    })
    expect(broker.read('bob', 0)).toEqual({ cursor: 1, events: [] })
  })

  test('uses a baseline cursor without replaying old notifications', () => {
    const broker = new CompletionEventBroker()
    broker.observeSession(session, 'alice')
    broker.observeSession({ ...session, status: 'waiting' }, 'alice')

    expect(broker.read('alice')).toEqual({ cursor: 1, events: [] })
    expect(broker.read('alice', 1)).toEqual({ cursor: 1, events: [] })
  })

  test('rebases a cursor left over from a previous server process', async () => {
    const broker = new CompletionEventBroker()

    expect(await broker.wait('alice', 42, undefined, 1_000)).toEqual({
      cursor: 0,
      events: [],
    })
  })

  test('wakes a long poll only for the requested system user', async () => {
    const broker = new CompletionEventBroker()
    broker.observeSession(session, 'alice')
    const aliceFeed = broker.wait('alice', 0, undefined, 1_000)

    broker.observeSession({ ...session, status: 'waiting' }, 'alice')

    expect(await aliceFeed).toMatchObject({
      cursor: 1,
      events: [{ sessionId: session.id, systemUser: 'alice' }],
    })
  })

  test('forgets removed sessions before an id is reused', () => {
    const broker = new CompletionEventBroker()
    broker.observeSessions([session], () => 'alice')
    broker.observeSessions([], () => 'alice')
    broker.observeSessions([{ ...session, status: 'waiting' }], () => 'alice')

    expect(broker.read('alice', 0).events).toEqual([])
  })

  test('tracks identical session ids independently for each system user', () => {
    const broker = new CompletionEventBroker()
    broker.observeSession(session, 'alice')
    broker.observeSession(session, 'bob')
    broker.observeSession({ ...session, status: 'waiting' }, 'alice')
    broker.observeSession({ ...session, status: 'waiting' }, 'bob')

    expect(broker.read('alice', 0).events).toHaveLength(1)
    expect(broker.read('bob', 0).events).toHaveLength(1)
  })

  test('log-backed sessions complete only through recordCompletion', () => {
    const broker = new CompletionEventBroker({ logProgress: () => 'log:10' })
    broker.observeSession(session, 'alice')
    broker.observeSession({ ...session, status: 'waiting' }, 'alice')
    expect(broker.read('alice', 0).events).toEqual([])

    const pushed: string[] = []
    broker.onEvent((event) => pushed.push(event.kind))
    broker.recordCompletion({ ...session, status: 'waiting' }, 'alice')
    expect(broker.read('alice', 0).events).toMatchObject([
      { kind: 'completion', body: 'The agent finished its current work cycle.' },
    ])
    expect(pushed).toEqual(['completion'])
  })

  test('announces a permission prompt once until the log moves on', () => {
    let progress = 'log:10'
    const broker = new CompletionEventBroker({ logProgress: () => progress })
    const observe = (status: Session['status']) =>
      broker.observeSession({ ...session, status }, 'alice')

    observe('working')
    observe('permission')
    observe('working') // scroll/redraw flicker over the same prompt
    observe('permission')
    progress = 'log:42'
    observe('working')
    observe('permission')

    expect(broker.read('alice', 0).events).toMatchObject([
      { id: 1, kind: 'permission', body: 'The agent is waiting for your input.' },
      { id: 2, kind: 'permission' },
    ])
  })
})
