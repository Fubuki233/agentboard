import { describe, expect, test } from 'bun:test'
import {
  VS_CODE_TMUX_TERM,
  VsCodeTmuxTerminfo,
  terminfoErrorMessage,
  type TerminfoRunner,
} from './terminalTerminfo'

describe('VsCodeTmuxTerminfo', () => {
  test('installs the packaged terminal entry in the remote user terminfo directory once', async () => {
    const calls: string[][] = []
    const runner: TerminfoRunner = async (args) => {
      calls.push(args)
    }
    const terminfo = new VsCodeTmuxTerminfo(
      '/extension/resources/agentboard-vscode.terminfo',
      '/remote-user',
      runner,
      async () => false,
    )

    await Promise.all([terminfo.ensure(), terminfo.ensure()])

    expect(calls).toEqual([[
      '-x',
      '-o',
      '/remote-user/.terminfo',
      '/extension/resources/agentboard-vscode.terminfo',
    ]])
    expect(VS_CODE_TMUX_TERM).toBe('agentboard-vscode')
  })

  test('reuses an installed entry without running tic again', async () => {
    const runner: TerminfoRunner = async () => {
      throw new Error('tic should not run')
    }
    const terminfo = new VsCodeTmuxTerminfo(
      '/extension/resources/agentboard-vscode.terminfo',
      '/remote-user',
      runner,
      async (entryPath) => entryPath === '/remote-user/.terminfo/a/agentboard-vscode',
    )

    await expect(terminfo.ensure()).resolves.toBeUndefined()
  })

  test('reports a missing tic executable clearly', () => {
    expect(terminfoErrorMessage({ code: 'ENOENT' })).toContain('ncurses terminfo')
  })
})
