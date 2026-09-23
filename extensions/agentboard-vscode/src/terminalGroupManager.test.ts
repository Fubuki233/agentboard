import { describe, expect, test } from 'bun:test'
import {
  parseTmuxWindow,
  TerminalGroupManager,
  type TerminalGroupRunner,
} from './terminalGroupManager'

describe('TerminalGroupManager', () => {
  test('creates an independent grouped session focused on the requested window', async () => {
    const calls: string[][] = []
    const runner: TerminalGroupRunner = async (args) => {
      calls.push(args)
      return ''
    }
    const manager = new TerminalGroupManager(() => 3_000, runner, () => 'vscode-group')

    await expect(manager.create('agentboard:@7')).resolves.toEqual({
      sessionName: 'vscode-group',
      attachTarget: 'vscode-group',
      historyTarget: 'vscode-group:@7',
    })
    expect(calls).toEqual([
      ['-u', 'has-session', '-t', 'agentboard'],
      ['-u', 'new-session', '-d', '-t', 'agentboard', '-s', 'vscode-group'],
      ['-u', 'set-option', '-t', 'vscode-group', 'mouse', 'off'],
      [
        '-u', 'set-option', '-t', 'vscode-group',
        '@agentboard_vscode_main_screen', 'on',
      ],
      ['-u', 'select-window', '-t', 'vscode-group:@7'],
    ])
  })

  test('uses the web-hidden internal session prefix by default', async () => {
    const calls: string[][] = []
    const runner: TerminalGroupRunner = async (args) => {
      calls.push(args)
      return ''
    }
    const manager = new TerminalGroupManager(() => 3_000, runner)

    await manager.create('agentboard:@7')
    const creation = calls.find((args) => args.includes('new-session'))
    const sessionName = creation?.[creation.indexOf('-s') + 1]
    expect(sessionName).toMatch(/^agentboard-ws-vscode-\d+-[0-9a-f]{12}$/)
  })

  test('removes a partially-created group when selecting the window fails', async () => {
    const calls: string[][] = []
    const runner: TerminalGroupRunner = async (args) => {
      calls.push(args)
      if (args.includes('select-window')) throw new Error('window disappeared')
      return ''
    }
    const manager = new TerminalGroupManager(() => 3_000, runner, () => 'vscode-group')

    await expect(manager.create('agentboard:@7')).rejects.toThrow('window disappeared')
    expect(calls.at(-1)).toEqual([
      '-u', 'kill-session', '-t', 'vscode-group',
    ])
  })

  test('removes a partially-created group when mouse setup fails', async () => {
    const calls: string[][] = []
    const runner: TerminalGroupRunner = async (args) => {
      calls.push(args)
      if (args.includes('set-option')) throw new Error('mouse option failed')
      return ''
    }
    const manager = new TerminalGroupManager(() => 3_000, runner, () => 'vscode-group')

    await expect(manager.create('agentboard:@7')).rejects.toThrow('mouse option failed')
    expect(calls.at(-1)).toEqual([
      '-u', 'kill-session', '-t', 'vscode-group',
    ])
  })

  test('requires an exact session and tmux window ID', () => {
    expect(parseTmuxWindow('agentboard:@12')).toEqual({
      session: 'agentboard',
      window: '@12',
    })
    expect(() => parseTmuxWindow('agentboard:project')).toThrow('Invalid tmux window target')
    expect(() => parseTmuxWindow('agentboard')).toThrow('Invalid tmux window target')
  })

  test('cleans only unattached extension-owned groups', async () => {
    const calls: string[][] = []
    const runner: TerminalGroupRunner = async (args) => {
      calls.push(args)
      if (args.includes('list-sessions')) {
        return [
          'agentboard\t2',
          'agentboard-vscode-123-012345abcdef\t0',
          'agentboard-ws-vscode-456-fedcba987654\t0',
          'agentboard-vscode-789-aaaaaaaaaaaa\t1',
          'agentboard-vscode-manual\t0',
        ].join('\n')
      }
      return ''
    }
    const manager = new TerminalGroupManager(() => 3_000, runner)

    await expect(manager.cleanupOrphans('agentboard')).resolves.toBe(2)
    expect(calls.filter((args) => args.includes('kill-session'))).toEqual([
      ['-u', 'kill-session', '-t', 'agentboard-ws-vscode-123-012345abcdef'],
      ['-u', 'kill-session', '-t', 'agentboard-ws-vscode-456-fedcba987654'],
    ])
    expect(calls.filter((args) => args.includes('rename-session'))).toEqual([
      [
        '-u', 'rename-session', '-t', 'agentboard-vscode-123-012345abcdef',
        'agentboard-ws-vscode-123-012345abcdef',
      ],
      [
        '-u', 'rename-session', '-t', 'agentboard-vscode-789-aaaaaaaaaaaa',
        'agentboard-ws-vscode-789-aaaaaaaaaaaa',
      ],
    ])
    expect(calls.filter((args) => args.includes('set-option'))).toEqual([[
      '-u', 'set-option', '-t', 'agentboard-ws-vscode-789-aaaaaaaaaaaa',
      'destroy-unattached', 'on',
    ]])
  })

  test('does not race startup cleanup against a group created by this process', async () => {
    const calls: string[][] = []
    const runner: TerminalGroupRunner = async (args) => {
      calls.push(args)
      if (args.includes('list-sessions')) {
        return [
          'agentboard-ws-vscode-456-fedcba987654\t0',
          'agentboard-ws-vscode-123-012345abcdef\t0',
        ].join('\n')
      }
      return ''
    }
    const manager = new TerminalGroupManager(
      () => 3_000,
      runner,
      () => 'unused',
      456,
    )

    await expect(manager.cleanupOrphans('agentboard')).resolves.toBe(1)
    expect(calls.filter((args) => args.includes('kill-session'))).toEqual([[
      '-u', 'kill-session', '-t', 'agentboard-ws-vscode-123-012345abcdef',
    ]])
  })
})
