import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'

const MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024

export type TerminalGroupRunner = (
  args: string[],
  timeoutMs: number,
) => Promise<string>

export interface TerminalGroup {
  sessionName: string
  attachTarget: string
  historyTarget: string
}

export class TerminalGroupManager {
  constructor(
    private readonly timeoutMs: () => number,
    private readonly runTmux: TerminalGroupRunner = executeTmux,
    private readonly createName: (baseSession: string) => string = defaultGroupName,
    private readonly ownerPid: number = process.pid,
  ) {}

  async create(tmuxWindow: string): Promise<TerminalGroup> {
    const target = parseTmuxWindow(tmuxWindow)
    const sessionName = this.createName(target.session)
    const timeoutMs = this.timeoutMs()

    await this.runTmux(['-u', 'has-session', '-t', target.session], timeoutMs)
    await this.runTmux([
      '-u',
      'new-session',
      '-d',
      '-t',
      target.session,
      '-s',
      sessionName,
    ], timeoutMs)
    try {
      // The terminal client uses the packaged `agentboard-vscode` terminfo,
      // whose outer alternate-screen pair is disabled. With mouse off VS Code
      // owns ordinary drag selection, Ctrl+C copy, and wheel scrolling.
      await this.runTmux([
        '-u',
        'set-option',
        '-t',
        sessionName,
        'mouse',
        'off',
      ], timeoutMs)
      await this.runTmux([
        '-u',
        'set-option',
        '-t',
        sessionName,
        '@agentboard_vscode_main_screen',
        'on',
      ], timeoutMs)
      await this.runTmux([
        '-u',
        'select-window',
        '-t',
        `${sessionName}:${target.window}`,
      ], timeoutMs)
    } catch (error) {
      await this.destroy(sessionName).catch(() => undefined)
      throw error
    }

    return {
      sessionName,
      attachTarget: sessionName,
      historyTarget: `${sessionName}:${target.window}`,
    }
  }

  async destroy(sessionName: string): Promise<void> {
    await this.runTmux(
      ['-u', 'kill-session', '-t', sessionName],
      this.timeoutMs(),
    )
  }

  async cleanupOrphans(baseSession: string): Promise<number> {
    const timeoutMs = this.timeoutMs()
    const output = await this.runTmux([
      '-u',
      'list-sessions',
      '-F',
      '#{session_name}\t#{session_attached}',
    ], timeoutMs)
    const sessions = output
      .split('\n')
      .map((line) => line.replace(/\r$/, '').split('\t'))

    let removed = 0
    for (const [rawName, attached] of sessions) {
      if (!rawName || !isManagedGroupSession(rawName, baseSession)) continue
      // cleanupOrphans() starts asynchronously during extension activation.
      // A terminal opened at the same time briefly has zero attached clients;
      // never let that startup sweep delete a group created by this process.
      if (managedGroupOwnerPid(rawName, baseSession) === this.ownerPid) continue
      let sessionName = rawName
      const migratedName = hiddenNameForLegacyGroup(rawName, baseSession)
      if (migratedName) {
        try {
          await this.runTmux([
            '-u', 'rename-session', '-t', rawName, migratedName,
          ], timeoutMs)
          sessionName = migratedName
        } catch {
          if (attached !== '0') continue
        }
      }
      if (attached !== '0') {
        if (migratedName) {
          await this.runTmux([
            '-u', 'set-option', '-t', sessionName, 'destroy-unattached', 'on',
          ], timeoutMs).catch(() => undefined)
        }
        continue
      }
      try {
        await this.destroy(sessionName)
        removed += 1
      } catch {
        // The session may have gained a client or exited after discovery.
      }
    }
    return removed
  }
}

export function parseTmuxWindow(target: string): {
  session: string
  window: string
} {
  const separator = target.indexOf(':')
  const session = separator > 0 ? target.slice(0, separator) : ''
  const window = separator > 0 ? target.slice(separator + 1) : ''
  if (!session || !/^@\d+$/.test(window)) {
    throw new Error(`Invalid tmux window target: ${target}`)
  }
  return { session, window }
}

function defaultGroupName(baseSession: string): string {
  return `${baseSession}-ws-vscode-${process.pid}-${randomBytes(6).toString('hex')}`
}

function isManagedGroupSession(sessionName: string, baseSession: string): boolean {
  return managedGroupOwnerPid(sessionName, baseSession) !== undefined
}

function managedGroupOwnerPid(
  sessionName: string,
  baseSession: string,
): number | undefined {
  const currentPrefix = `${baseSession}-ws-vscode-`
  const legacyPrefix = `${baseSession}-vscode-`
  const suffix = sessionName.startsWith(currentPrefix)
    ? sessionName.slice(currentPrefix.length)
    : sessionName.startsWith(legacyPrefix)
      ? sessionName.slice(legacyPrefix.length)
      : ''
  const match = suffix.match(/^(\d+)-[0-9a-f]{12}$/)
  if (!match?.[1]) return undefined
  const ownerPid = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(ownerPid) ? ownerPid : undefined
}

function hiddenNameForLegacyGroup(
  sessionName: string,
  baseSession: string,
): string | undefined {
  const legacyPrefix = `${baseSession}-vscode-`
  if (!sessionName.startsWith(legacyPrefix)) return undefined
  return `${baseSession}-ws-vscode-${sessionName.slice(legacyPrefix.length)}`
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

export function terminalGroupErrorMessage(error: unknown): string {
  const failure = error as NodeJS.ErrnoException & { stderr?: string }
  if (failure?.code === 'ENOENT') {
    return 'tmux is not available in the remote VS Code extension host PATH.'
  }
  return failure?.stderr?.trim() || failure?.message || 'Unable to open the tmux session.'
}
