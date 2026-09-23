import { execFile } from 'node:child_process'
import {
  keepShellAfterSessionCommand,
  normalizeSessionCreateCommand,
} from '../../../src/server/agentDetection'
import { generateSessionName } from '../../../src/server/nameGenerator'
import type { LocalSessionSettings } from './types'

const MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024

export type SessionCreateTmuxRunner = (
  args: string[],
  timeoutMs: number,
) => Promise<string>

export interface CreatedTmuxSession {
  tmuxWindow: string
  name: string
}

export class SessionCreator {
  constructor(
    private readonly settings: () => LocalSessionSettings,
    private readonly runTmux: SessionCreateTmuxRunner = executeTmux,
    private readonly createName: () => string = generateSessionName,
  ) {}

  async create(projectPath: string, command?: string): Promise<CreatedTmuxSession> {
    const settings = this.settings()
    const tmuxSession = settings.tmuxSession.trim() || 'agentboard'
    const name = this.createName()
    const finalCommand = normalizeSessionCreateCommand(command)
    const paneCommand = keepShellAfterSessionCommand(finalCommand)
    const common = [
      '-d', '-P', '-F', '#{window_id}',
      '-n', name,
      '-c', projectPath,
      paneCommand,
    ]

    let sessionExists = true
    try {
      await this.runTmux(
        ['-u', 'has-session', '-t', tmuxSession],
        settings.commandTimeoutMs,
      )
    } catch (error) {
      if (!isMissingTmuxSession(error)) throw error
      sessionExists = false
    }

    let output: string
    if (sessionExists) {
      try {
        output = await this.runTmux([
          // A trailing colon asks tmux to choose the next unused index. A bare
          // session name resolves to its current window and may collide.
          '-u', 'new-window', '-t', `${tmuxSession}:`, ...common,
        ], Math.max(settings.commandTimeoutMs, 15_000))
      } catch (error) {
        if (!isMissingTmuxSession(error)) throw error
        output = await this.runTmux([
          '-u', 'new-session', '-s', tmuxSession, ...common,
        ], Math.max(settings.commandTimeoutMs, 15_000))
      }
    } else {
      output = await this.runTmux([
        '-u', 'new-session', '-s', tmuxSession, ...common,
      ], Math.max(settings.commandTimeoutMs, 15_000))
    }

    const windowId = output.trim()
    if (!/^@\d+$/.test(windowId)) {
      throw new Error('tmux did not return the new window ID.')
    }
    return { tmuxWindow: `${tmuxSession}:${windowId}`, name }
  }
}

export function sessionCreateErrorMessage(error: unknown): string {
  const failure = error as NodeJS.ErrnoException & { stderr?: string }
  if (failure?.code === 'ENOENT') {
    return 'tmux is not available in the remote VS Code extension host PATH.'
  }
  return failure?.stderr?.trim() || failure?.message || 'Unable to create the tmux session.'
}

function executeTmux(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('tmux', args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: MAX_PROCESS_OUTPUT_BYTES,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolve(stdout)
        return
      }
      const failure = error as NodeJS.ErrnoException & { stderr?: string }
      failure.stderr = stderr
      reject(failure)
    })
  })
}

function isMissingTmuxSession(error: unknown): boolean {
  const failure = error as NodeJS.ErrnoException & { stderr?: string }
  const message = `${failure?.stderr || ''} ${failure?.message || ''}`.toLowerCase()
  return (
    message.includes("can't find session") ||
    message.includes('session not found') ||
    message.includes('no server running') ||
    message.includes('failed to connect to server') ||
    (message.includes('error connecting to') && message.includes('no such file or directory'))
  )
}
