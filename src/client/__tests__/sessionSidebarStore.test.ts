import { beforeEach, describe, expect, test } from 'bun:test'
import {
  DEFAULT_SYSTEM_USER_KEY,
  getSystemUserKey,
  normalizeSessionSidebarPreferences,
  useSessionSidebarStore,
} from '../stores/sessionSidebarStore'

beforeEach(() => {
  useSessionSidebarStore.setState({ preferencesBySystemUser: {} })
})

describe('session sidebar store', () => {
  test('keeps pin and hidden preferences isolated by Unix user', () => {
    const store = useSessionSidebarStore.getState()
    store.togglePinnedSession('zyh', 'session-1')
    store.setSessionHidden('zyh', 'session-2', true)
    store.togglePinnedSession('sr', 'session-3')

    const preferences = useSessionSidebarStore.getState().preferencesBySystemUser
    expect(preferences.zyh).toEqual({
      pinnedSessionIds: ['session-1'],
      hiddenSessionIds: ['session-2'],
      hiddenExpanded: true,
    })
    expect(preferences.sr).toEqual({
      pinnedSessionIds: ['session-3'],
      hiddenSessionIds: [],
      hiddenExpanded: false,
    })
  })

  test('toggles, restores, and prunes pins without pruning hidden sessions', () => {
    const store = useSessionSidebarStore.getState()
    store.togglePinnedSession('zyh', 'session-1')
    store.togglePinnedSession('zyh', 'session-1')
    store.setSessionHidden('zyh', 'session-1', true)
    store.setSessionHidden('zyh', 'session-1', false)
    store.togglePinnedSession('zyh', 'stale')
    store.setSessionHidden('zyh', 'missing', true)
    store.pruneMissingSessions('zyh', ['active'])

    expect(useSessionSidebarStore.getState().preferencesBySystemUser.zyh).toEqual({
      pinnedSessionIds: [],
      hiddenSessionIds: ['missing'],
      hiddenExpanded: true,
    })
  })

  test('rehydrates hidden sessions from persistent browser storage', async () => {
    const storage = useSessionSidebarStore.persist.getOptions().storage
    if (!storage) throw new Error('Expected sidebar persistence storage')

    useSessionSidebarStore.setState({ preferencesBySystemUser: {} })
    await storage.setItem('agentboard-session-sidebar', {
      state: {
        preferencesBySystemUser: {
          zyh: {
            pinnedSessionIds: [],
            hiddenSessionIds: ['running-session'],
            hiddenExpanded: true,
          },
        },
      },
      version: 1,
    })
    await useSessionSidebarStore.persist.rehydrate()

    expect(
      useSessionSidebarStore.getState().preferencesBySystemUser.zyh.hiddenSessionIds
    ).toEqual(['running-session'])
  })

  test('normalizes malformed persisted values and missing usernames', () => {
    expect(getSystemUserKey('  ')).toBe(DEFAULT_SYSTEM_USER_KEY)
    expect(normalizeSessionSidebarPreferences({
      pinnedSessionIds: ['one', 'one', 42],
      hiddenSessionIds: ['two', null],
      hiddenExpanded: 'yes',
    })).toEqual({
      pinnedSessionIds: ['one'],
      hiddenSessionIds: ['two'],
      hiddenExpanded: false,
    })
  })
})
