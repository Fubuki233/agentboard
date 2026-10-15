// ensureSessionAsync: the refresh-tick ensure must not spawn tmux synchronously
// while the base session's identity (server pid + session id) is unchanged.
import { describe, expect, test } from 'bun:test'
import { SessionManager } from '../SessionManager'
import { TmuxTimeoutError } from '../tmuxTimeout'

const SESSION = 'agentboard'

function createFakeTmux({ exists = true } = {}) {
  const state = {
    exists,
    pid: 4242,
    sessionId: '$0',
    probeError: null as Error | null,
  }
  const syncCalls: string[][] = []
  const asyncCalls: string[][] = []

  const command = (args: string[]) => (args[0] === '-u' ? args[1] : args[0])

  const runTmux = (args: string[]): string => {
    syncCalls.push(args)
    switch (command(args)) {
      case 'has-session':
        if (!state.exists) throw new Error(`can't find session: =${SESSION}`)
        return ''
      case 'new-session':
        state.exists = true
        return ''
      case 'list-sessions':
        return state.exists ? `${SESSION}\t\n` : ''
      case 'display-message':
        return `${state.pid}\n`
      case 'set-option':
      case 'set-environment':
      case 'show-option':
        return ''
      default:
        throw new Error(`unexpected sync tmux command: ${args.join(' ')}`)
    }
  }

  const runTmuxAsync = async (args: string[]): Promise<string> => {
    asyncCalls.push(args)
    if (command(args) !== 'display-message') {
      throw new Error(`unexpected async tmux command: ${args.join(' ')}`)
    }
    if (state.probeError) throw state.probeError
    if (!state.exists) throw new Error(`can't find session: =${SESSION}`)
    return `${state.pid}\t${state.sessionId}\n`
  }

  const manager = new SessionManager(SESSION, {
    runTmux,
    runTmuxAsync,
    recoverTmuxSocket: () => false,
    rememberTmuxServerPid: () => {},
  })
  return { state, syncCalls, asyncCalls, manager }
}

const commandsOf = (calls: string[][]) =>
  calls.map((args) => (args[0] === '-u' ? args[1] : args[0]))

describe('SessionManager.ensureSessionAsync', () => {
  test('first call runs the full sync ensure and probes asynchronously', async () => {
    const tmux = createFakeTmux()
    const result = await tmux.manager.ensureSessionAsync()

    expect(result).toEqual({ canPruneWsSessions: true, createdBaseSession: false })
    expect(commandsOf(tmux.syncCalls)).toContain('has-session')
    expect(commandsOf(tmux.asyncCalls)).toEqual(['display-message', 'display-message'])
    const probe = tmux.asyncCalls[0]
    expect(probe).toContain(`=${SESSION}:`)
    expect(probe.join(' ')).toContain('#{pid}')
    expect(probe.join(' ')).toContain('#{session_id}')
  })

  test('unchanged identity: zero sync tmux calls, one async probe', async () => {
    const tmux = createFakeTmux()
    await tmux.manager.ensureSessionAsync()
    tmux.syncCalls.length = 0
    tmux.asyncCalls.length = 0

    for (let i = 0; i < 3; i++) {
      const result = await tmux.manager.ensureSessionAsync()
      expect(result).toEqual({ canPruneWsSessions: true, createdBaseSession: false })
    }

    expect(tmux.syncCalls).toHaveLength(0)
    expect(commandsOf(tmux.asyncCalls)).toEqual([
      'display-message',
      'display-message',
      'display-message',
    ])
  })

  test('changed server pid takes the sync path again', async () => {
    const tmux = createFakeTmux()
    await tmux.manager.ensureSessionAsync()
    tmux.syncCalls.length = 0

    tmux.state.pid = 5151
    await tmux.manager.ensureSessionAsync()
    expect(commandsOf(tmux.syncCalls)).toContain('has-session')

    // ...and the new identity is remembered.
    tmux.syncCalls.length = 0
    await tmux.manager.ensureSessionAsync()
    expect(tmux.syncCalls).toHaveLength(0)
  })

  test('changed session id (session recreated) takes the sync path again', async () => {
    const tmux = createFakeTmux()
    await tmux.manager.ensureSessionAsync()
    tmux.syncCalls.length = 0

    tmux.state.sessionId = '$7'
    await tmux.manager.ensureSessionAsync()
    expect(commandsOf(tmux.syncCalls)).toContain('has-session')
  })

  test('missing session falls back to the sync path, which creates it', async () => {
    const tmux = createFakeTmux({ exists: false })
    await tmux.manager.ensureSessionAsync()

    expect(commandsOf(tmux.syncCalls)).toContain('new-session')
    expect(tmux.state.exists).toBe(true)

    tmux.syncCalls.length = 0
    await tmux.manager.ensureSessionAsync()
    expect(tmux.syncCalls).toHaveLength(0)
  })

  test('probe timeout rejects with TmuxTimeoutError and never runs sync tmux', async () => {
    const tmux = createFakeTmux()
    tmux.state.probeError = new TmuxTimeoutError('display-message', 1000)

    await expect(tmux.manager.ensureSessionAsync()).rejects.toBeInstanceOf(TmuxTimeoutError)
    expect(tmux.syncCalls).toHaveLength(0)
  })

  test('setMouseMode invalidates the remembered identity', async () => {
    const tmux = createFakeTmux()
    await tmux.manager.ensureSessionAsync()
    tmux.manager.setMouseMode(false)
    tmux.syncCalls.length = 0

    await tmux.manager.ensureSessionAsync()
    expect(commandsOf(tmux.syncCalls)).toContain('has-session')
  })

  test('setTerminalColors invalidates the remembered identity', async () => {
    const tmux = createFakeTmux()
    await tmux.manager.ensureSessionAsync()
    tmux.manager.setTerminalColors(false)
    tmux.syncCalls.length = 0

    await tmux.manager.ensureSessionAsync()
    expect(commandsOf(tmux.syncCalls)).toContain('has-session')
  })

  test('without an async override, async calls delegate to the sync runTmux override', async () => {
    const calls: string[] = []
    const manager = new SessionManager(SESSION, {
      runTmux: (args) => {
        const cmd = args[0] === '-u' ? args[1] : args[0]
        calls.push(cmd)
        if (cmd === 'display-message') return args.join(' ').includes('#{session_id}') ? '1\t$0\n' : '1\n'
        if (cmd === 'list-sessions') return `${SESSION}\t\n`
        return ''
      },
    })

    await manager.ensureSessionAsync()
    calls.length = 0
    await manager.ensureSessionAsync()
    expect(calls).toEqual(['display-message'])
  })
})
