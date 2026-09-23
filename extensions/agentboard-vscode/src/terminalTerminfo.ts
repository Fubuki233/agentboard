import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024

export const VS_CODE_TMUX_TERM = 'agentboard-vscode'

export type TerminfoRunner = (args: string[]) => Promise<void>
export type TerminfoExists = (entryPath: string) => Promise<boolean>

/**
 * Installs the terminal description used only by Agentboard-created VS Code
 * terminals. It is deliberately kept in the remote user's standard terminfo
 * directory: tmux consults its own environment, not the terminal's TERMINFO.
 */
export class VsCodeTmuxTerminfo {
  private installation: Promise<void> | undefined

  constructor(
    private readonly sourcePath: string,
    private readonly homeDirectory = os.homedir(),
    private readonly runTic: TerminfoRunner = executeTic,
    private readonly entryExists: TerminfoExists = hasTerminfoEntry,
  ) {}

  ensure(): Promise<void> {
    this.installation ??= this.install()
    return this.installation
  }

  private async install(): Promise<void> {
    const entryPath = path.join(
      this.homeDirectory,
      '.terminfo',
      VS_CODE_TMUX_TERM[0],
      VS_CODE_TMUX_TERM,
    )
    if (await this.entryExists(entryPath)) return
    await this.runTic([
      '-x',
      '-o',
      path.join(this.homeDirectory, '.terminfo'),
      this.sourcePath,
    ])
  }
}

function executeTic(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('tic', args, {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: MAX_PROCESS_OUTPUT_BYTES,
    }, (error, _stdout, stderr) => {
      if (!error) {
        resolve()
        return
      }
      const failure = error as NodeJS.ErrnoException & { stderr?: string }
      failure.stderr = stderr
      reject(failure)
    })
  })
}

async function hasTerminfoEntry(entryPath: string): Promise<boolean> {
  try {
    await access(entryPath)
    return true
  } catch {
    return false
  }
}

export function terminfoErrorMessage(error: unknown): string {
  const failure = error as NodeJS.ErrnoException & { stderr?: string }
  if (failure?.code === 'ENOENT') {
    return 'Unable to prepare the Agentboard terminal. Install ncurses terminfo (tic) on the remote host.'
  }
  return failure?.stderr?.trim() || failure?.message || 'Unable to prepare the Agentboard terminal.'
}
