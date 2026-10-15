import { describe, expect, test } from 'bun:test'
import { selectSessionsKilledByTmuxRestart } from '../tmuxRestartRecovery'

const sessions = [
  { sessionId: 'a', currentWindow: 'agentboard:@1' },
  { sessionId: 'b', currentWindow: 'agentboard:@61' },
  { sessionId: 'c', currentWindow: null },
  { sessionId: 'd', currentWindow: 'agentboard:@7' },
]

describe('selectSessionsKilledByTmuxRestart', () => {
  test('returns [] when tmux server did not restart', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: false,
        activeSessions: sessions,
        liveWindows: [],
      })
    ).toEqual([])
  })

  test('returns [] when live windows are unknown', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: sessions,
        liveWindows: null,
      })
    ).toEqual([])
  })

  test('excludes sessions with no current window', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: [{ sessionId: 'c', currentWindow: null }],
        liveWindows: [],
      })
    ).toEqual([])
  })

  test('excludes sessions whose window still exists', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: sessions,
        liveWindows: ['agentboard:@1', 'agentboard:@61', 'agentboard:@7'],
      })
    ).toEqual([])
  })

  test('includes sessions whose window is gone, preserving input order', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: sessions,
        liveWindows: ['agentboard:@61'],
      })
    ).toEqual(['a', 'd'])
  })

  test('order follows input, not window ids', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: [
          { sessionId: 'z', currentWindow: 'agentboard:@9' },
          { sessionId: 'm', currentWindow: 'agentboard:@2' },
          { sessionId: 'a', currentWindow: 'agentboard:@5' },
        ],
        liveWindows: [],
      })
    ).toEqual(['z', 'm', 'a'])
  })

  test('empty live window list means every live-recorded session was killed', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: sessions,
        liveWindows: [],
      })
    ).toEqual(['a', 'b', 'd'])
  })

  test('empty activeSessions returns []', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: [],
        liveWindows: ['agentboard:@1'],
      })
    ).toEqual([])
  })

  test('does not invent ids for windows that are live but unknown to the DB', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: [{ sessionId: 'a', currentWindow: 'agentboard:@1' }],
        liveWindows: ['agentboard:@99', 'agentboard:@100'],
      })
    ).toEqual(['a'])
  })

  test('does not duplicate when liveWindows has duplicates', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: [
          { sessionId: 'a', currentWindow: 'agentboard:@1' },
          { sessionId: 'b', currentWindow: 'agentboard:@2' },
        ],
        liveWindows: ['agentboard:@2', 'agentboard:@2'],
      })
    ).toEqual(['a'])
  })

  test('matches windows exactly, not by prefix', () => {
    expect(
      selectSessionsKilledByTmuxRestart({
        tmuxServerRestarted: true,
        activeSessions: [{ sessionId: 'a', currentWindow: 'agentboard:@6' }],
        liveWindows: ['agentboard:@61'],
      })
    ).toEqual(['a'])
  })

  test('does not mutate inputs', () => {
    const active = sessions.map((s) => ({ ...s }))
    const live = ['agentboard:@61']
    selectSessionsKilledByTmuxRestart({
      tmuxServerRestarted: true,
      activeSessions: active,
      liveWindows: live,
    })
    expect(active).toEqual(sessions)
    expect(live).toEqual(['agentboard:@61'])
  })
})
