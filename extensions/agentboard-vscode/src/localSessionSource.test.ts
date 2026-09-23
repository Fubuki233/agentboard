import { describe, expect, test } from 'bun:test'
import {
  LocalSessionError,
  LocalSessionSource,
  userMessageForLocalSessionError,
  type HelperRunner,
  type TmuxRunner,
} from './localSessionSource'

const settings = () => ({
  tmuxSession: 'agentboard',
  databasePath: '/home/test/.agentboard/agentboard.db',
  commandTimeoutMs: 3_000,
  workingGracePeriodMs: 4_000,
  historyMaxAgeHours: 168,
})

const emptyHelper: HelperRunner = async () => JSON.stringify({
  ok: true,
  available: true,
  records: [],
})

function windowLine(command = 'codex'): string {
  return ['@1', '1', 'project', '/workspace/project', '100', '90', command].join('\t') + '\n'
}

function createSource(
  runner: TmuxRunner,
  options: {
    helper?: HelperRunner
    now?: () => number
    hostname?: () => string
  } = {},
): LocalSessionSource {
  return new LocalSessionSource(settings, {
    runTmux: runner,
    runHelper: options.helper ?? emptyHelper,
    helperPath: '/extension/resources/session-db-helper.ts',
    now: options.now,
    hostname: options.hostname ?? (() => 'remote-host'),
  })
}

describe('LocalSessionSource', () => {
  test('discovers a tmux window and infers activity from pane changes', async () => {
    let content = 'Waiting for input'
    const runner: TmuxRunner = async (args) => {
      if (args.includes('list-windows')) return windowLine()
      if (args.includes('display-message')) return '120\t40\n'
      return content
    }
    let now = 1_000_000
    const source = createSource(runner, { now: () => now })

    const first = await source.sessions()
    expect(first).toMatchObject({
      tmuxSession: 'agentboard',
      host: 'remote-host',
      lifecycleAvailable: true,
    })
    expect(first.sessions[0]).toMatchObject({
      id: 'agentboard:@1',
      projectPath: '/workspace/project',
      status: 'waiting',
      agentType: 'codex',
      host: 'remote-host',
    })

    content = 'Running command'
    now += 1_000
    const second = await source.sessions()
    expect(second.sessions[0]?.status).toBe('working')
  })

  test('merges thread titles and exposes sleeping and history records', async () => {
    const runner: TmuxRunner = async (args) => {
      if (args.includes('list-windows')) return windowLine()
      if (args.includes('display-message')) return '80\t24\n'
      return 'ready'
    }
    const records = [
      {
        sessionId: 'active-id',
        logFilePath: '/logs/active.jsonl',
        projectPath: '/workspace/project',
        agentType: 'codex',
        displayName: 'Implement VS Code integration',
        fallbackName: 'project',
        createdAt: '2026-08-29T00:00:00.000Z',
        lastActivityAt: '2026-08-29T01:00:00.000Z',
        currentWindow: 'agentboard:@1',
        isPinned: true,
      },
      {
        sessionId: 'sleeping-id',
        logFilePath: '/logs/sleeping.jsonl',
        projectPath: '/workspace/sleeping',
        agentType: 'claude',
        displayName: 'Sleeping title',
        fallbackName: 'sleeping',
        createdAt: '2026-08-28T00:00:00.000Z',
        lastActivityAt: '2026-08-28T01:00:00.000Z',
        currentWindow: null,
        isPinned: true,
      },
      {
        sessionId: 'history-id',
        logFilePath: '/logs/history.jsonl',
        projectPath: '/workspace/history',
        agentType: 'codex',
        displayName: 'History title',
        fallbackName: 'history',
        createdAt: '2026-08-27T00:00:00.000Z',
        lastActivityAt: '2026-08-27T01:00:00.000Z',
        currentWindow: null,
        isPinned: false,
      },
    ]
    const helper: HelperRunner = async () => JSON.stringify({
      ok: true,
      available: true,
      records,
    })
    const source = createSource(runner, { helper })
    const snapshot = await source.sessions()

    expect(snapshot.sessions[0]).toMatchObject({
      name: 'Implement VS Code integration',
      agentSessionId: 'active-id',
      agentSessionName: 'Implement VS Code integration',
    })
    expect(snapshot.sleeping[0]?.displayName).toBe('Sleeping title')
    expect(snapshot.history[0]?.displayName).toBe('History title')
  })

  test('keeps session titles when database records use legacy tmux window indices', async () => {
    const runner: TmuxRunner = async (args) => {
      if (args.includes('list-windows')) return windowLine()
      if (args.includes('display-message')) return '80\t24\n'
      return 'ready'
    }
    const helper: HelperRunner = async () => JSON.stringify({
      ok: true,
      available: true,
      records: [{
        sessionId: 'legacy-id',
        logFilePath: '/logs/legacy.jsonl',
        projectPath: '/workspace/project',
        agentType: 'codex',
        displayName: 'Persisted session title',
        fallbackName: 'project',
        createdAt: '2026-08-29T00:00:00.000Z',
        lastActivityAt: '2026-08-29T01:00:00.000Z',
        currentWindow: 'agentboard:1',
        isPinned: true,
      }],
    })
    const snapshot = await createSource(runner, { helper }).sessions()

    expect(snapshot.sessions[0]).toMatchObject({
      name: 'Persisted session title',
      agentSessionId: 'legacy-id',
    })
  })

  test('runs hibernate with stable agent and tmux identifiers', async () => {
    const helperCalls: string[][] = []
    const helper: HelperRunner = async (_helperPath, args) => {
      helperCalls.push(args)
      return JSON.stringify({ ok: true })
    }
    const source = createSource(async () => '', { helper })

    await source.hibernate({
      id: 'agentboard:@1',
      name: 'Title',
      tmuxWindow: 'agentboard:@1',
      projectPath: '/workspace/project',
      status: 'waiting',
      lastActivity: '2026-08-29T01:00:00.000Z',
      createdAt: '2026-08-29T00:00:00.000Z',
      source: 'managed',
      agentSessionId: 'agent-id',
      command: 'codex',
    })

    expect(helperCalls).toEqual([[
      'hibernate',
      '/home/test/.agentboard/agentboard.db',
      'agent-id',
      'agentboard:@1',
      'codex',
    ]])
  })

  test('detects a permission prompt on the initial capture', async () => {
    const runner: TmuxRunner = async (args) => {
      if (args.includes('list-windows')) return windowLine('claude')
      if (args.includes('display-message')) return '80\t24\n'
      return 'Do you want to proceed? [Y/n]'
    }
    const source = createSource(runner)

    expect((await source.sessions()).sessions[0]?.status).toBe('permission')
  })

  test('treats an absent tmux session as an empty active result', async () => {
    const runner: TmuxRunner = async () => {
      const error = new Error("can't find session: agentboard") as Error & { stderr?: string }
      error.stderr = "can't find session: agentboard"
      throw error
    }
    const source = createSource(runner)

    await expect(source.sessions()).resolves.toMatchObject({
      sessions: [],
      sleeping: [],
      history: [],
      tmuxSession: 'agentboard',
      host: 'remote-host',
    })
  })

  test('maps a missing tmux executable to an actionable message', async () => {
    const runner: TmuxRunner = async () => {
      const error = new Error('spawn tmux ENOENT') as NodeJS.ErrnoException
      error.code = 'ENOENT'
      throw error
    }
    const source = createSource(runner)

    try {
      await source.sessions()
      throw new Error('Expected local discovery to fail')
    } catch (error) {
      expect(error).toBeInstanceOf(LocalSessionError)
      expect(userMessageForLocalSessionError(error)).toContain('remote extension host PATH')
    }
  })

  test('ignores malformed and bootstrap window rows', async () => {
    const runner: TmuxRunner = async (args) => {
      if (args.includes('list-windows')) {
        return `malformed\n${windowLine()}@2\t2\t__agentboard_root__\t/tmp\t100\t90\ttail\n`
      }
      if (args.includes('display-message')) return '80\t24\n'
      return 'ready'
    }
    const source = createSource(runner)

    expect((await source.sessions()).sessions).toHaveLength(1)
  })
})
