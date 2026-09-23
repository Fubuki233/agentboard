import * as vscode from 'vscode'
import { LocalSessionSource, userMessageForLocalSessionError } from './localSessionSource'
import {
  groupSessions,
  groupSessionsByWorkspace,
  projectName,
  resolveActiveSessionTarget,
  resolveDormantSessionTarget,
  workspaceIconColor,
  workspaceIconColors,
  type SessionGroup,
  type WorkspaceGroup,
} from './sessionModel'
import type { AgentSession, Session, SessionSnapshot, SessionStatus } from './types'

type ProviderState =
  | { kind: 'loading' }
  | { kind: 'ready'; snapshot: SessionSnapshot }
  | { kind: 'error'; error: unknown; message: string }

interface GroupNode {
  kind: 'group'
  group: SessionGroup
}

interface SessionNode {
  kind: 'session'
  session: Session
}

interface WorkspaceNode {
  kind: 'workspace'
  workspace: WorkspaceGroup<Session>
}

interface DormantWorkspaceNode {
  kind: 'dormant-workspace'
  bucket: 'sleeping' | 'history'
  workspace: WorkspaceGroup<AgentSession>
}

interface DormantGroupNode {
  kind: 'dormant-group'
  bucket: 'sleeping' | 'history'
  sessions: AgentSession[]
}

interface DormantSessionNode {
  kind: 'dormant-session'
  bucket: 'sleeping' | 'history'
  session: AgentSession
}

interface StateNode {
  kind: 'state'
  label: string
  icon: string
  command?: string
  tooltip?: string
}

export type SessionTreeNode =
  | GroupNode
  | WorkspaceNode
  | DormantWorkspaceNode
  | SessionNode
  | DormantGroupNode
  | DormantSessionNode
  | StateNode

const STATUS_ICONS: Record<SessionStatus, string> = {
  permission: 'shield',
  working: 'sync~spin',
  waiting: 'clock',
  unknown: 'question',
}

const STATUS_COLORS: Partial<Record<SessionStatus, string>> = {
  permission: 'notificationsWarningIcon.foreground',
  working: 'testing.iconPassed',
  waiting: 'charts.yellow',
}

export class AgentboardSessionProvider implements vscode.TreeDataProvider<SessionTreeNode>, vscode.Disposable {
  private readonly treeEmitter = new vscode.EventEmitter<SessionTreeNode | undefined>()
  private readonly snapshotEmitter = new vscode.EventEmitter<ProviderState>()
  private state: ProviderState = { kind: 'loading' }
  private timer: ReturnType<typeof setInterval> | null = null
  private refreshPromise: Promise<void> | null = null
  private workspaceColors = new Map<string, string>()

  readonly onDidChangeTreeData = this.treeEmitter.event
  readonly onDidChangeSnapshot = this.snapshotEmitter.event

  constructor(private readonly source: LocalSessionSource) {}

  start(): void {
    this.resetTimer()
    void this.refresh()
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.treeEmitter.dispose()
    this.snapshotEmitter.dispose()
  }

  currentState(): ProviderState {
    return this.state
  }

  currentSessions(): Session[] {
    return this.state.kind === 'ready' ? this.state.snapshot.sessions : []
  }

  session(sessionId: string): Session | undefined {
    return this.currentSessions().find((session) => session.id === sessionId)
  }

  resolveSession(value: unknown): Session | undefined {
    return resolveActiveSessionTarget(value, this.currentSessions())
  }

  resolveDormantSession(value: unknown): AgentSession | undefined {
    const dormant = this.state.kind === 'ready'
      ? [...this.state.snapshot.sleeping, ...this.state.snapshot.history]
      : []
    return resolveDormantSessionTarget(value, dormant)
  }

  resetTimer(): void {
    if (this.timer) clearInterval(this.timer)
    const seconds = Math.max(
      1,
      vscode.workspace.getConfiguration('agentboard').get<number>('refreshInterval', 3),
    )
    this.timer = setInterval(() => void this.refresh(), seconds * 1000)
  }

  async refresh(notifyOnError = false): Promise<void> {
    if (this.refreshPromise) return this.refreshPromise
    this.refreshPromise = this.load(notifyOnError).finally(() => {
      this.refreshPromise = null
    })
    return this.refreshPromise
  }

  private async load(notifyOnError: boolean): Promise<void> {
    if (this.state.kind !== 'ready') this.setState({ kind: 'loading' })
    try {
      const snapshot = await this.source.sessions()
      this.workspaceColors = workspaceIconColors([
        ...snapshot.sessions.map((session) => session.projectPath),
        ...snapshot.sleeping.map((session) => session.projectPath),
        ...snapshot.history.map((session) => session.projectPath),
      ])
      this.setState({ kind: 'ready', snapshot })
    } catch (error) {
      const message = userMessageForLocalSessionError(error)
      this.setState({ kind: 'error', error, message })
      if (notifyOnError) void vscode.window.showErrorMessage(message)
    }
  }

  private setState(state: ProviderState): void {
    this.state = state
    this.treeEmitter.fire(undefined)
    this.snapshotEmitter.fire(state)
  }

  getTreeItem(node: SessionTreeNode): vscode.TreeItem {
    if (node.kind === 'state') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None)
      item.iconPath = new vscode.ThemeIcon(node.icon)
      item.tooltip = node.tooltip ?? node.label
      if (node.command) {
        item.command = { command: node.command, title: node.label }
      }
      return item
    }

    if (node.kind === 'group') {
      const item = new vscode.TreeItem(node.group.label, vscode.TreeItemCollapsibleState.Expanded)
      const color = STATUS_COLORS[node.group.status]
      item.iconPath = new vscode.ThemeIcon(
        STATUS_ICONS[node.group.status],
        color ? new vscode.ThemeColor(color) : undefined,
      )
      item.contextValue = 'agentboard.group'
      return item
    }

    if (node.kind === 'dormant-group') {
      const label = node.bucket === 'sleeping'
        ? `Sleeping (${node.sessions.length})`
        : `History (${node.sessions.length})`
      const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed)
      item.iconPath = new vscode.ThemeIcon(node.bucket === 'sleeping' ? 'archive' : 'history')
      item.contextValue = `agentboard.${node.bucket}.group`
      return item
    }

    if (node.kind === 'workspace') {
      const { projectPath, sessions } = node.workspace
      const item = new vscode.TreeItem(
        projectName(projectPath),
        vscode.TreeItemCollapsibleState.Expanded,
      )
      item.description = projectPath
      item.contextValue = 'agentboard.workspace'
      item.iconPath = new vscode.ThemeIcon(
        'folder',
        new vscode.ThemeColor(this.workspaceColor(projectPath)),
      )
      item.tooltip = `${projectPath} · ${sessions.length} session${sessions.length === 1 ? '' : 's'}`
      return item
    }

    if (node.kind === 'dormant-workspace') {
      const { projectPath, sessions } = node.workspace
      const item = new vscode.TreeItem(
        projectName(projectPath),
        vscode.TreeItemCollapsibleState.Expanded,
      )
      item.description = projectPath
      item.contextValue = `agentboard.${node.bucket}.workspace`
      item.iconPath = new vscode.ThemeIcon(
        'folder',
        new vscode.ThemeColor(this.workspaceColor(projectPath)),
      )
      item.tooltip = `${projectPath} · ${sessions.length} ${node.bucket} session${sessions.length === 1 ? '' : 's'}`
      return item
    }

    if (node.kind === 'dormant-session') {
      const { session } = node
      const item = new vscode.TreeItem(
        session.displayName,
        vscode.TreeItemCollapsibleState.None,
      )
      item.description = projectName(session.projectPath)
      item.contextValue = `agentboard.session.${node.bucket}`
      item.iconPath = new vscode.ThemeIcon(
        node.bucket === 'sleeping' ? 'debug-pause' : 'history',
        new vscode.ThemeColor(this.workspaceColor(session.projectPath)),
      )
      const tooltip = new vscode.MarkdownString(undefined, true)
      tooltip.appendMarkdown(`**${session.displayName}**\n\n`)
      tooltip.appendText(`${session.projectPath} · ${session.lastActivityAt}`)
      if (session.lastUserMessage) {
        tooltip.appendMarkdown('\n\n')
        tooltip.appendText(session.lastUserMessage)
      }
      item.tooltip = tooltip
      item.command = {
        command: 'agentboard.wakeSession',
        title: 'Wake and Open Session',
        arguments: [session.sessionId],
      }
      return item
    }

    const { session } = node
    const title = session.agentSessionName?.trim() || session.name
    const item = new vscode.TreeItem(title, vscode.TreeItemCollapsibleState.None)
    const location = [projectName(session.projectPath), session.host].filter(Boolean).join(' · ')
    item.description = location
    item.contextValue = 'agentboard.session.active'
    item.iconPath = new vscode.ThemeIcon(
      session.agentType === 'codex' ? 'sparkle' : 'terminal',
      new vscode.ThemeColor(this.workspaceColor(session.projectPath)),
    )
    const tooltip = new vscode.MarkdownString(undefined, true)
    tooltip.appendMarkdown(`**${title}**\n\n`)
    tooltip.appendText(`${session.status} · ${session.tmuxWindow} · ${session.projectPath}`)
    if (session.lastUserMessage) {
      tooltip.appendMarkdown('\n\n')
      tooltip.appendText(session.lastUserMessage)
    }
    item.tooltip = tooltip
    item.command = {
      command: 'agentboard.openSession',
      title: 'Open Session',
      arguments: [session.id],
    }
    return item
  }

  getChildren(node?: SessionTreeNode): SessionTreeNode[] {
    if (node?.kind === 'group') {
      if (node.group.status === 'working') {
        return groupSessionsByWorkspace(node.group.sessions).map((workspace) => ({
          kind: 'workspace',
          workspace,
        }))
      }
      return node.group.sessions.map((session) => ({ kind: 'session', session }))
    }
    if (node?.kind === 'workspace') {
      return node.workspace.sessions.map((session) => ({ kind: 'session', session }))
    }
    if (node?.kind === 'dormant-group') {
      return groupSessionsByWorkspace(node.sessions).map((workspace) => ({
        kind: 'dormant-workspace',
        bucket: node.bucket,
        workspace,
      }))
    }
    if (node?.kind === 'dormant-workspace') {
      return node.workspace.sessions.map((session) => ({
        kind: 'dormant-session',
        bucket: node.bucket,
        session,
      }))
    }
    if (node) return []

    if (this.state.kind === 'loading') {
      return [{ kind: 'state', label: 'Loading sessions…', icon: 'loading~spin' }]
    }
    if (this.state.kind === 'error') {
      return [{
        kind: 'state',
        label: 'Retry loading sessions',
        icon: 'warning',
        command: 'agentboard.refreshSessions',
        tooltip: this.state.message,
      }]
    }
    const roots: SessionTreeNode[] = groupSessions(this.state.snapshot.sessions)
      .map((group) => ({ kind: 'group', group }))
    if (this.state.snapshot.sleeping.length > 0) {
      roots.push({
        kind: 'dormant-group',
        bucket: 'sleeping',
        sessions: this.state.snapshot.sleeping,
      })
    }
    if (this.state.snapshot.history.length > 0) {
      roots.push({
        kind: 'dormant-group',
        bucket: 'history',
        sessions: this.state.snapshot.history,
      })
    }
    if (this.state.snapshot.lifecycleError) {
      roots.push({
        kind: 'state',
        label: 'Sleeping and History unavailable',
        icon: 'warning',
        tooltip: this.state.snapshot.lifecycleError,
      })
    }
    if (roots.length === 0) {
      roots.push({
        kind: 'state',
        label: `Create a session in tmux ${this.state.snapshot.tmuxSession}`,
        icon: 'add',
        command: 'agentboard.createSession',
      })
    }
    return roots
  }

  private workspaceColor(projectPath: string): string {
    return this.workspaceColors.get(projectPath) ?? workspaceIconColor(projectPath)
  }
}

export type { ProviderState }
