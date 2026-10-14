import { beforeEach, describe, expect, test } from 'bun:test'
import type { Session } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'
import {
  nextUnreadSessionIds,
  pruneUnreadSessionIds,
  withoutUnreadSessionId,
} from '../utils/unreadSessions'

function session(id: string, status: Session['status']): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath: '/tmp/project',
    status,
    lastActivity: '2024-01-01T00:00:00.000Z',
    createdAt: '2024-01-01T00:00:00.000Z',
    source: 'managed',
  }
}

describe('nextUnreadSessionIds', () => {
  test('marks a session unread when it finishes out of view', () => {
    const unread = nextUnreadSessionIds([], [session('a', 'working')], [session('a', 'waiting')], 'b')
    expect(unread).toEqual(['a'])
  })

  test('the session being viewed never becomes unread', () => {
    const unread = nextUnreadSessionIds([], [session('a', 'working')], [session('a', 'waiting')], 'a')
    expect(unread).toEqual([])
  })

  test('only working -> waiting counts as finishing', () => {
    expect(nextUnreadSessionIds([], [session('a', 'working')], [session('a', 'permission')], null)).toEqual([])
    expect(nextUnreadSessionIds([], [session('a', 'unknown')], [session('a', 'waiting')], null)).toEqual([])
    expect(nextUnreadSessionIds([], [], [session('a', 'waiting')], null)).toEqual([])
  })

  test('starting work again clears unread', () => {
    expect(nextUnreadSessionIds(['a'], [session('a', 'waiting')], [session('a', 'working')], null)).toEqual([])
  })

  test('keeps the same array when nothing changes', () => {
    const unread = ['a']
    expect(nextUnreadSessionIds(unread, [session('a', 'waiting')], [session('a', 'waiting')], null)).toBe(unread)
  })
})

describe('unread id helpers', () => {
  test('prunes sessions that are gone', () => {
    expect(pruneUnreadSessionIds(['a', 'b'], [session('b', 'waiting')])).toEqual(['b'])
    const unread = ['b']
    expect(pruneUnreadSessionIds(unread, [session('b', 'waiting')])).toBe(unread)
  })

  test('removes one id', () => {
    expect(withoutUnreadSessionId(['a', 'b'], 'a')).toEqual(['b'])
    const unread = ['a']
    expect(withoutUnreadSessionId(unread, null)).toBe(unread)
    expect(withoutUnreadSessionId(unread, 'z')).toBe(unread)
  })
})

describe('session store unread tracking', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessions: [],
      selectedSessionId: null,
      selectedHibernatingSessionId: null,
      unreadSessionIds: [],
      hasLoaded: false,
    })
  })

  test('snapshots mark background completions and selecting reads them', () => {
    const store = useSessionStore.getState()
    store.setSelectedSessionId('a')
    store.setSessions([session('a', 'working'), session('b', 'working')])
    useSessionStore.getState().setSessions([session('a', 'waiting'), session('b', 'waiting')])
    expect(useSessionStore.getState().unreadSessionIds).toEqual(['b'])

    useSessionStore.getState().setSelectedSessionId('b')
    expect(useSessionStore.getState().unreadSessionIds).toEqual([])
  })

  test('single session updates mark completions too', () => {
    useSessionStore.getState().setSessions([session('a', 'working')])
    useSessionStore.getState().updateSession(session('a', 'waiting'))
    expect(useSessionStore.getState().unreadSessionIds).toEqual(['a'])
    useSessionStore.getState().markSessionRead('a')
    expect(useSessionStore.getState().unreadSessionIds).toEqual([])
  })

  test('killed sessions drop out of unread', () => {
    useSessionStore.setState({ unreadSessionIds: ['a', 'b'] })
    useSessionStore.getState().setSessions([session('b', 'waiting')])
    expect(useSessionStore.getState().unreadSessionIds).toEqual(['b'])
  })
})
