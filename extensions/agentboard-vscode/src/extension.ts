import os from 'node:os'
import path from 'node:path'
import * as vscode from 'vscode'
import { DashboardPanel } from './dashboardPanel'
import { parseFileTarget, type FileTarget } from './fileTarget'
import { runNewSessionFlow } from './newSessionFlow'
import {
  LocalSessionSource,
  userMessageForLocalSessionError,
} from './localSessionSource'
import { AgentboardSessionProvider, type ProviderState } from './sessionProvider'
import { completedSessions, projectName } from './sessionModel'
import { SessionCreator } from './sessionCreator'
import {
  TerminalGroupManager,
  terminalGroupErrorMessage,
} from './terminalGroupManager'
import {
  VsCodeTmuxTerminfo,
  terminfoErrorMessage,
} from './terminalTerminfo'
import { terminalLaunch } from './terminalLaunch'
import type { LocalSessionSettings, Session } from './types'

function settings(): LocalSessionSettings {
  const configuration = vscode.workspace.getConfiguration('agentboard')
  const configuredDatabasePath = configuration.get<string>('databasePath', '').trim()
  return {
    tmuxSession: configuration.get<string>('tmuxSession', 'agentboard'),
    databasePath: configuredDatabasePath
      ? expandHome(configuredDatabasePath)
      : path.join(os.homedir(), '.agentboard', 'agentboard.db'),
    commandTimeoutMs: 3_000,
    workingGracePeriodMs: Math.max(
      0,
      configuration.get<number>('workingGracePeriod', 4) * 1_000,
    ),
    historyMaxAgeHours: Math.max(
      1,
      configuration.get<number>('historyMaxAgeHours', 168),
    ),
  }
}

function isSession(value: unknown): value is Session {
  return Boolean(
    value &&
    typeof value === 'object' &&
    typeof (value as Partial<Session>).id === 'string' &&
    typeof (value as Partial<Session>).projectPath === 'string',
  )
}

function isFileTarget(value: unknown): value is FileTarget {
  return Boolean(
    value &&
    typeof value === 'object' &&
    typeof (value as Partial<FileTarget>).path === 'string',
  )
}

class SessionTerminalManager implements vscode.Disposable {
  private readonly terminals = new Map<string, {
    terminal: vscode.Terminal
    groupName: string
  }>()
  private readonly opening = new Map<string, Promise<void>>()
  private readonly closeListener = vscode.window.onDidCloseTerminal((terminal) => {
    for (const [sessionId, candidate] of this.terminals) {
      if (candidate.terminal !== terminal) continue
      this.terminals.delete(sessionId)
      void this.groups.destroy(candidate.groupName).catch(() => undefined)
    }
  })

  constructor(
    private readonly groups: TerminalGroupManager,
    private readonly terminfo: VsCodeTmuxTerminfo,
  ) {}

  open(session: Session): void {
    const existing = this.terminals.get(session.id)
    if (existing) {
      existing.terminal.show()
      return
    }
    if (this.opening.has(session.id)) return
    const operation = this.create(session).finally(() => {
      if (this.opening.get(session.id) === operation) this.opening.delete(session.id)
    })
    this.opening.set(session.id, operation)
  }

  dispose(): void {
    this.closeListener.dispose()
    for (const candidate of this.terminals.values()) {
      void this.groups.destroy(candidate.groupName).catch(() => undefined)
    }
    this.terminals.clear()
  }

  private async create(session: Session): Promise<void> {
    let group: Awaited<ReturnType<TerminalGroupManager['create']>>
    try {
      await this.terminfo.ensure()
    } catch (error) {
      void vscode.window.showErrorMessage(terminfoErrorMessage(error))
      return
    }
    try {
      group = await this.groups.create(session.tmuxWindow)
    } catch (error) {
      void vscode.window.showErrorMessage(terminalGroupErrorMessage(error))
      return
    }
    try {
      const title = session.agentSessionName?.trim() || session.name
      const terminal = vscode.window.createTerminal({
        name: `Agentboard: ${title}`,
        ...terminalLaunch(group),
        cwd: remoteUriForPath(session.projectPath),
        iconPath: new vscode.ThemeIcon('terminal'),
        message: `Attached to ${session.tmuxWindow}`,
      })
      this.terminals.set(session.id, { terminal, groupName: group.sessionName })
      terminal.show()
    } catch (error) {
      await this.groups.destroy(group.sessionName).catch(() => undefined)
      void vscode.window.showErrorMessage(terminalGroupErrorMessage(error))
    }
  }
}

class CompletionNotifier implements vscode.Disposable {
  private previousStatuses = new Map<string, Session['status']>()
  private readonly subscription: vscode.Disposable

  constructor(
    provider: AgentboardSessionProvider,
    private readonly terminals: SessionTerminalManager,
  ) {
    this.subscription = provider.onDidChangeSnapshot((state) => {
      if (state.kind !== 'ready') return
      const nextStatuses = new Map(
        state.snapshot.sessions.map((session) => [session.id, session.status]),
      )
      const notify = vscode.workspace
        .getConfiguration('agentboard')
        .get<boolean>('notifyOnCompletion', true)
      if (notify) {
        for (const session of completedSessions(
          this.previousStatuses,
          state.snapshot.sessions,
        )) {
          void this.notify(session)
        }
      }
      this.previousStatuses = nextStatuses
    })
  }

  dispose(): void {
    this.subscription.dispose()
  }

  private async notify(session: Session): Promise<void> {
    const title = session.agentSessionName?.trim() || session.name || 'Agentboard'
    const summary = session.activitySummary?.trim()
    const action = await vscode.window.showInformationMessage(
      summary ? `${title} completed — ${summary}` : `${title} completed.`,
      'Open terminal',
    )
    if (action === 'Open terminal') this.terminals.open(session)
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const source = new LocalSessionSource(settings, {
    helperPath: vscode.Uri.joinPath(
      context.extensionUri,
      'resources',
      'session-db-helper.ts',
    ).fsPath,
  })
  const provider = new AgentboardSessionProvider(source)
  const dashboard = new DashboardPanel(provider, context.extensionUri)
  const terminalGroups = new TerminalGroupManager(() => settings().commandTimeoutMs)
  const terminalTerminfo = new VsCodeTmuxTerminfo(vscode.Uri.joinPath(
    context.extensionUri,
    'resources',
    'agentboard-vscode.terminfo',
  ).fsPath)
  const terminals = new SessionTerminalManager(terminalGroups, terminalTerminfo)
  const sessionCreator = new SessionCreator(settings)
  const completionNotifier = new CompletionNotifier(provider, terminals)
  const tree = vscode.window.createTreeView('agentboard.sessions', {
    treeDataProvider: provider,
    showCollapseAll: true,
  })
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40)
  statusBar.command = 'agentboard.openDashboard'
  statusBar.tooltip = 'Open Agentboard dashboard'
  statusBar.show()

  const updateStatusBar = (state: ProviderState) => {
    if (state.kind === 'loading') {
      statusBar.text = '$(sync~spin) Agentboard'
      statusBar.tooltip = 'Inspecting the remote tmux session'
      return
    }
    if (state.kind === 'error') {
      statusBar.text = '$(warning) Agentboard'
      statusBar.tooltip = state.message
      return
    }
    statusBar.text = `$(terminal-tmux) Agentboard ${state.snapshot.sessions.length}`
    statusBar.tooltip = [
      `${state.snapshot.host} · tmux ${state.snapshot.tmuxSession}`,
      `${state.snapshot.sleeping.length} sleeping · ${state.snapshot.history.length} history`,
    ].join('\n')
  }

  context.subscriptions.push(
    provider,
    dashboard,
    terminals,
    completionNotifier,
    tree,
    statusBar,
    provider.onDidChangeSnapshot(updateStatusBar),
    vscode.commands.registerCommand('agentboard.refreshSessions', () => provider.refresh(true)),
    vscode.commands.registerCommand('agentboard.createSession', () => (
      runNewSessionFlow(sessionCreator, provider, terminals)
    )),
    vscode.commands.registerCommand('agentboard.openDashboard', (session?: unknown) => {
      dashboard.show(provider.resolveSession(session))
    }),
    vscode.commands.registerCommand('agentboard.openSession', async (input?: unknown) => {
      const resolved = provider.resolveSession(input)
      if (input !== undefined && !resolved) {
        void vscode.window.showWarningMessage('That session is no longer active. Refreshing Agentboard.')
        await provider.refresh()
        return
      }
      const selected = resolved ?? await pickSession(provider.currentSessions())
      if (selected) terminals.open(selected)
    }),
    vscode.commands.registerCommand('agentboard.hibernateSession', async (input?: unknown) => {
      const session = provider.resolveSession(input)
      if (!session) return showMissingSession(provider)
      await runLifecycleAction('Hibernating session…', async () => {
        await source.hibernate(session)
      }, `${session.agentSessionName || session.name} is sleeping.`, provider)
    }),
    vscode.commands.registerCommand('agentboard.closeSession', async (input?: unknown) => {
      const session = provider.resolveSession(input)
      if (!session) return showMissingSession(provider)
      const confirmed = await vscode.window.showWarningMessage(
        `Close ${session.agentSessionName || session.name}? The tmux window and its running process will stop.`,
        { modal: true },
        'Close session',
      )
      if (confirmed !== 'Close session') return
      await runLifecycleAction('Closing session…', async () => {
        await source.close(session)
      }, `${session.agentSessionName || session.name} was closed.`, provider)
    }),
    vscode.commands.registerCommand('agentboard.wakeSession', async (input?: unknown) => {
      const session = provider.resolveDormantSession(input)
      if (!session) return showMissingSession(provider)
      const woke = await runLifecycleAction('Waking session…', async () => {
        await source.wake(session.sessionId)
      }, `${session.displayName} is active.`, provider)
      if (!woke) return
      const active = provider.currentSessions().find(
        (candidate) => candidate.agentSessionId === session.sessionId,
      )
      if (active) {
        terminals.open(active)
      } else {
        void vscode.window.showWarningMessage(
          `${session.displayName} started, but its tmux window is not visible yet. Refresh Agentboard to open it.`,
        )
      }
    }),
    vscode.commands.registerCommand('agentboard.moveSessionToHistory', async (input?: unknown) => {
      const session = provider.resolveDormantSession(input)
      if (!session) return showMissingSession(provider)
      await runLifecycleAction('Moving session to History…', async () => {
        await source.moveToHistory(session.sessionId)
      }, `${session.displayName} moved to History.`, provider)
    }),
    vscode.commands.registerCommand('agentboard.addProjectToWorkspace', (input?: unknown) => {
      const session = provider.resolveSession(input)
      return addProjectToWorkspace(session)
    }),
    vscode.commands.registerCommand('agentboard.openFile', (target?: unknown) => {
      return openFile(provider.resolveSession(target) ?? target)
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('agentboard')) return
      provider.resetTimer()
      void provider.refresh(true)
    }),
  )

  updateStatusBar(provider.currentState())
  void terminalGroups.cleanupOrphans(settings().tmuxSession).catch(() => undefined)
  provider.start()
}

export function deactivate(): void {}

async function pickSession(sessions: Session[]): Promise<Session | undefined> {
  if (sessions.length === 0) {
    void vscode.window.showInformationMessage('No Agentboard tmux windows were found.')
    return undefined
  }
  const selected = await vscode.window.showQuickPick(
    sessions.map((session) => ({
      label: session.agentSessionName?.trim() || session.name,
      description: `${session.status} · ${projectName(session.projectPath)}`,
      detail: session.tmuxWindow,
      session,
    })),
    {
      title: 'Open Agentboard session terminal',
      placeHolder: 'Select a tmux window',
      matchOnDescription: true,
      matchOnDetail: true,
    },
  )
  return selected?.session
}

async function runLifecycleAction(
  title: string,
  action: () => Promise<void>,
  successMessage: string,
  provider: AgentboardSessionProvider,
): Promise<boolean> {
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: false },
      action,
    )
    await provider.refresh(true)
    void vscode.window.showInformationMessage(successMessage)
    return true
  } catch (error) {
    void vscode.window.showErrorMessage(userMessageForLocalSessionError(error))
    return false
  }
}

async function showMissingSession(provider: AgentboardSessionProvider): Promise<void> {
  void vscode.window.showWarningMessage('That session no longer exists. Refreshing Agentboard.')
  await provider.refresh()
}

async function addProjectToWorkspace(session?: Session): Promise<void> {
  if (!session) {
    void vscode.window.showWarningMessage('Select an Agentboard session first.')
    return
  }

  const uri = remoteUriForPath(session.projectPath)
  try {
    const stat = await vscode.workspace.fs.stat(uri)
    if ((stat.type & vscode.FileType.Directory) === 0) {
      void vscode.window.showErrorMessage('The session project path is not a directory.')
      return
    }
  } catch {
    void vscode.window.showErrorMessage(`Project directory does not exist: ${session.projectPath}`)
    return
  }

  const folders = vscode.workspace.workspaceFolders ?? []
  if (folders.some((folder) => folder.uri.toString() === uri.toString())) {
    void vscode.window.showInformationMessage(`${projectName(session.projectPath)} is already in this workspace.`)
    return
  }
  if (folders.length === 0) {
    await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: false })
    return
  }
  const added = vscode.workspace.updateWorkspaceFolders(folders.length, 0, {
    uri,
    name: projectName(session.projectPath),
  })
  if (!added) void vscode.window.showErrorMessage('VS Code could not add the project to this workspace.')
}

async function openFile(target?: unknown): Promise<void> {
  const session = isSession(target) ? target : undefined
  const providedTarget = isFileTarget(target) && !isSession(target) ? target : undefined
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  const projectPath = session?.projectPath ?? workspaceRoot

  let uri: vscode.Uri
  let line: number | undefined
  let column: number | undefined
  if (providedTarget) {
    const parsed = parseFileTarget(providedTarget.path, projectPath)
    uri = remoteUriForPath(parsed.path)
    line = providedTarget.line ?? parsed.line
    column = providedTarget.column ?? parsed.column
  } else {
    const selection = await vscode.window.showOpenDialog({
      title: 'Open Agentboard file',
      defaultUri: projectPath ? remoteUriForPath(projectPath) : undefined,
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      openLabel: 'Open in VS Code',
    })
    if (!selection?.[0]) return
    uri = selection[0]
  }

  try {
    const stat = await vscode.workspace.fs.stat(uri)
    if ((stat.type & vscode.FileType.Directory) !== 0) {
      void vscode.window.showErrorMessage(`Path is a directory: ${uri.fsPath}`)
      return
    }
  } catch {
    void vscode.window.showErrorMessage(`File does not exist or cannot be read: ${uri.fsPath}`)
    return
  }

  try {
    const document = await vscode.workspace.openTextDocument(uri)
    const editor = await vscode.window.showTextDocument(document, { preview: true })
    if (line) {
      const lineIndex = Math.max(0, Math.min(line - 1, document.lineCount - 1))
      const lineLength = document.lineAt(lineIndex).text.length
      const columnIndex = Math.max(0, Math.min((column ?? 1) - 1, lineLength))
      const position = new vscode.Position(lineIndex, columnIndex)
      editor.selection = new vscode.Selection(position, position)
      editor.revealRange(
        new vscode.Range(position, position),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport,
      )
    }
  } catch {
    await vscode.commands.executeCommand('vscode.open', uri)
  }
}

function remoteUriForPath(remotePath: string): vscode.Uri {
  const workspaceUri = vscode.workspace.workspaceFolders?.[0]?.uri
  if (workspaceUri && workspaceUri.scheme !== 'file') {
    return workspaceUri.with({ path: remotePath, query: '', fragment: '' })
  }
  return vscode.Uri.file(remotePath)
}

function expandHome(value: string): string {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2))
  return value
}
