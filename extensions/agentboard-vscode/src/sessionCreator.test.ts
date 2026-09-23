import { describe, expect, test } from 'bun:test'
import {
  SessionCreator,
  type SessionCreateTmuxRunner,
} from './sessionCreator'

const settings = () => ({
  tmuxSession: 'agentboard',
  databasePath: '/tmp/agentboard.db',
  commandTimeoutMs: 3_000,
  workingGracePeriodMs: 4_000,
  historyMaxAgeHours: 168,
})

describe('SessionCreator', () => {
  test('creates a window in the exact managed tmux session', async () => {
    const calls: string[][] = []
    const runner: SessionCreateTmuxRunner = async (args) => {
      calls.push(args)
      if (args.includes('has-session')) return ''
      return '@7\n'
    }
    const creator = new SessionCreator(settings, runner, () => 'fresh-zone')

    await expect(creator.create('/workspace/project', 'codex --search')).resolves.toEqual({
      tmuxWindow: 'agentboard:@7',
      name: 'fresh-zone',
    })
    expect(calls[0]).toEqual(['-u', 'has-session', '-t', 'agentboard'])
    expect(calls[1]).toEqual([
      '-u', 'new-window', '-t', 'agentboard:',
      '-d', '-P', '-F', '#{window_id}',
      '-n', 'fresh-zone', '-c', '/workspace/project',
      'trap \':\' INT; codex --search; trap - INT; exec "${SHELL:-/bin/sh}" -i',
    ])
  })

  test('creates the managed session when its tmux server session is absent', async () => {
    const calls: string[][] = []
    const runner: SessionCreateTmuxRunner = async (args) => {
      calls.push(args)
      if (args.includes('has-session')) {
        const error = new Error("can't find session: agentboard") as Error & { stderr?: string }
        error.stderr = "can't find session: agentboard"
        throw error
      }
      return '@0\n'
    }
    const creator = new SessionCreator(settings, runner, () => 'bold-arch')

    await expect(creator.create('/workspace/project', 'codex')).resolves.toEqual({
      tmuxWindow: 'agentboard:@0',
      name: 'bold-arch',
    })
    expect(calls[1]).toEqual([
      '-u', 'new-session', '-s', 'agentboard',
      '-d', '-P', '-F', '#{window_id}',
      '-n', 'bold-arch', '-c', '/workspace/project',
      'trap \':\' INT; codex; trap - INT; exec "${SHELL:-/bin/sh}" -i',
    ])
  })

  test('creates the managed session when no tmux server socket exists yet', async () => {
    let callCount = 0
    const runner: SessionCreateTmuxRunner = async () => {
      callCount += 1
      if (callCount === 1) {
        const error = new Error('error connecting to /tmp/tmux/default (No such file or directory)') as Error & { stderr?: string }
        error.stderr = 'error connecting to /tmp/tmux/default (No such file or directory)'
        throw error
      }
      return '@0\n'
    }
    const creator = new SessionCreator(settings, runner, () => 'first-session')

    await expect(creator.create('/workspace/project', 'codex')).resolves.toEqual({
      tmuxWindow: 'agentboard:@0',
      name: 'first-session',
    })
    expect(callCount).toBe(2)
  })

  test('does not hide unrelated tmux creation failures', async () => {
    const runner: SessionCreateTmuxRunner = async () => {
      throw new Error('permission denied')
    }
    const creator = new SessionCreator(settings, runner, () => 'bold-arch')

    await expect(creator.create('/workspace/project', 'codex')).rejects.toThrow(
      'permission denied',
    )
  })
})
