import os from 'node:os'
import * as vscode from 'vscode'
import { inferAgentType } from '../../../src/server/agentDetection'
import {
  SessionCreator,
  sessionCreateErrorMessage,
} from './sessionCreator'
import type { Session } from './types'

interface SessionLookup {
  refresh(notifyOnError?: boolean): Promise<void>
  session(sessionId: string): Session | undefined
}

interface SessionOpener {
  open(session: Session): void
}

export async function runNewSessionFlow(
  creator: SessionCreator,
  sessions: SessionLookup,
  opener: SessionOpener,
): Promise<void> {
  const defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri
    ?? remoteUriForPath(os.homedir())
  const selected = await vscode.window.showOpenDialog({
    title: 'Select a project directory for the new Agentboard session',
    defaultUri,
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Use Project',
  })
  if (!selected?.[0]) return

  try {
    const stat = await vscode.workspace.fs.stat(selected[0])
    if ((stat.type & vscode.FileType.Directory) === 0) {
      void vscode.window.showErrorMessage('Select a project directory.')
      return
    }
  } catch {
    void vscode.window.showErrorMessage(`Project directory cannot be read: ${selected[0].fsPath}`)
    return
  }

  const configuredCommand = vscode.workspace
    .getConfiguration('agentboard')
    .get<string>('defaultCommand', 'codex')
  const command = await vscode.window.showInputBox({
    title: 'Start Agent Session',
    prompt: 'Command executed in the selected remote project directory',
    value: configuredCommand,
    ignoreFocusOut: true,
    validateInput: (value) => value.trim() ? undefined : 'Enter an agent command.',
  })
  if (command === undefined || !command.trim()) return

  try {
    const created = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Creating Agentboard session…',
        cancellable: false,
      },
      () => creator.create(selected[0].fsPath, command),
    )
    await sessions.refresh(true)
    const now = new Date().toISOString()
    const session = sessions.session(created.tmuxWindow) ?? {
      id: created.tmuxWindow,
      name: created.name,
      tmuxWindow: created.tmuxWindow,
      projectPath: selected[0].fsPath,
      status: 'unknown' as const,
      lastActivity: now,
      createdAt: now,
      agentType: inferAgentType(command),
      source: 'managed' as const,
      command: command.trim(),
    }
    opener.open(session)
    void vscode.window.showInformationMessage(`Created ${created.name}.`)
  } catch (error) {
    void vscode.window.showErrorMessage(sessionCreateErrorMessage(error))
  }
}

function remoteUriForPath(remotePath: string): vscode.Uri {
  const workspaceUri = vscode.workspace.workspaceFolders?.[0]?.uri
  if (workspaceUri && workspaceUri.scheme !== 'file') {
    return workspaceUri.with({ path: remotePath, query: '', fragment: '' })
  }
  return vscode.Uri.file(remotePath)
}
