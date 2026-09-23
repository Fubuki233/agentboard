import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import { AgentboardSessionProvider, type ProviderState } from './sessionProvider'
import type { Session } from './types'

interface DashboardMessage {
  type?: unknown
  sessionId?: unknown
}

export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | null = null
  private selectedSessionId: string | null = null
  private readonly disposables: vscode.Disposable[] = []

  constructor(
    private readonly provider: AgentboardSessionProvider,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.disposables.push(provider.onDidChangeSnapshot(() => this.postState()))
  }

  dispose(): void {
    this.panel?.dispose()
    for (const disposable of this.disposables) disposable.dispose()
  }

  show(session?: Session): void {
    if (session) this.selectedSessionId = session.id
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active)
      void this.postState()
      return
    }

    this.panel = vscode.window.createWebviewPanel(
      'agentboard.dashboard',
      'Agentboard',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    )
    this.panel.iconPath = vscode.Uri.joinPath(
      this.extensionUri,
      'resources',
      'agentboard.svg',
    )
    this.panel.webview.html = dashboardHtml(this.panel.webview)
    this.panel.onDidDispose(() => { this.panel = null })
    this.panel.webview.onDidReceiveMessage((message: DashboardMessage) => {
      void this.handleMessage(message)
    })
    void this.postState()
  }

  private async handleMessage(message: DashboardMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.postState()
        break
      case 'refresh':
        await this.provider.refresh(true)
        break
      case 'select':
        if (typeof message.sessionId === 'string') {
          this.selectedSessionId = message.sessionId
          await this.postState()
        }
        break
      case 'openTerminal': {
        const session = typeof message.sessionId === 'string'
          ? this.provider.session(message.sessionId)
          : undefined
        if (session) await vscode.commands.executeCommand('agentboard.openSession', session)
        break
      }
      case 'openProject': {
        const session = typeof message.sessionId === 'string'
          ? this.provider.session(message.sessionId)
          : undefined
        if (session) await vscode.commands.executeCommand('agentboard.addProjectToWorkspace', session)
        break
      }
      case 'openFile': {
        const session = typeof message.sessionId === 'string'
          ? this.provider.session(message.sessionId)
          : undefined
        await vscode.commands.executeCommand('agentboard.openFile', session)
        break
      }
      case 'hibernate':
        await vscode.commands.executeCommand('agentboard.hibernateSession', message.sessionId)
        break
      case 'close':
        await vscode.commands.executeCommand('agentboard.closeSession', message.sessionId)
        break
      case 'wake':
        await vscode.commands.executeCommand('agentboard.wakeSession', message.sessionId)
        break
      case 'moveHistory':
        await vscode.commands.executeCommand('agentboard.moveSessionToHistory', message.sessionId)
        break
    }
  }

  private async postState(): Promise<void> {
    if (!this.panel) return
    const state = this.provider.currentState()
    const selectedStillExists = this.selectedSessionId &&
      this.provider.session(this.selectedSessionId)
    if (!selectedStillExists) {
      this.selectedSessionId = this.provider.currentSessions()[0]?.id ?? null
    }
    await this.panel.webview.postMessage(serializeState(state, this.selectedSessionId))
  }
}

function serializeState(state: ProviderState, selectedSessionId: string | null) {
  if (state.kind === 'ready') {
    return {
      type: 'state',
      kind: 'ready',
      sessions: state.snapshot.sessions,
      sleeping: state.snapshot.sleeping,
      history: state.snapshot.history,
      lifecycleError: state.snapshot.lifecycleError,
      tmuxSession: state.snapshot.tmuxSession,
      host: state.snapshot.host,
      selectedSessionId,
    }
  }
  if (state.kind === 'error') {
    return {
      type: 'state',
      kind: 'error',
      message: state.message,
      sessions: [],
      selectedSessionId: null,
    }
  }
  return { type: 'state', kind: 'loading', sessions: [], selectedSessionId: null }
}

function dashboardHtml(webview: vscode.Webview): string {
  const nonce = randomBytes(16).toString('base64')
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Agentboard</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); }
    button { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 2px; padding: 7px 11px; cursor: pointer; }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary { color: var(--vscode-foreground); background: var(--vscode-button-secondaryBackground); }
    .shell { min-height: 100vh; display: grid; grid-template-rows: auto 1fr; }
    header { display: flex; gap: 12px; align-items: center; padding: 14px 18px; border-bottom: 1px solid var(--vscode-panel-border); }
    header h1 { font-size: 16px; margin: 0 auto 0 0; }
    .meta { color: var(--vscode-descriptionForeground); font-size: 12px; }
    main { min-height: 0; display: grid; grid-template-columns: minmax(240px, 34%) 1fr; }
    .sessions { overflow: auto; padding: 10px; border-right: 1px solid var(--vscode-panel-border); }
    .session { width: 100%; display: grid; grid-template-columns: 10px 1fr auto; gap: 9px; align-items: start; margin-bottom: 5px; padding: 10px; text-align: left; color: var(--vscode-foreground); background: transparent; }
    .session:hover { background: var(--vscode-list-hoverBackground); }
    .session.selected { color: var(--vscode-list-activeSelectionForeground); background: var(--vscode-list-activeSelectionBackground); }
    .dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; background: var(--vscode-descriptionForeground); }
    .dot.working { background: var(--vscode-testing-iconPassed); }
    .dot.waiting { background: var(--vscode-charts-yellow); }
    .dot.permission { background: var(--vscode-notificationsWarningIcon-foreground); }
    .session-name { overflow-wrap: anywhere; font-weight: 600; }
    .session-path { margin-top: 3px; color: var(--vscode-descriptionForeground); font-size: 12px; overflow-wrap: anywhere; }
    .section-title { padding: 14px 10px 6px; color: var(--vscode-descriptionForeground); font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .dormant { display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; padding: 9px 10px; border-radius: 2px; }
    .dormant:hover { background: var(--vscode-list-hoverBackground); }
    .dormant-actions { display: flex; gap: 5px; }
    .dormant-actions button { padding: 4px 7px; }
    .detail { overflow: auto; padding: clamp(18px, 4vw, 42px); }
    .detail h2 { margin: 0 0 8px; font-size: 22px; }
    .detail-grid { display: grid; grid-template-columns: max-content 1fr; gap: 10px 18px; margin: 24px 0; }
    .detail-grid dt { color: var(--vscode-descriptionForeground); }
    .detail-grid dd { margin: 0; overflow-wrap: anywhere; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .state { padding: 28px; color: var(--vscode-descriptionForeground); text-align: center; }
    @media (max-width: 700px) { main { grid-template-columns: 1fr; } .sessions { max-height: 42vh; border-right: 0; border-bottom: 1px solid var(--vscode-panel-border); } }
  </style>
</head>
<body>
  <div class="shell">
    <header>
      <h1>Agentboard</h1>
      <span id="meta" class="meta"></span>
      <button id="refresh">Refresh</button>
    </header>
    <main>
      <section id="sessions" class="sessions" aria-label="Agent sessions"></section>
      <section id="detail" class="detail"></section>
    </main>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const sessionsElement = document.getElementById('sessions');
    const detailElement = document.getElementById('detail');
    const metaElement = document.getElementById('meta');
    document.getElementById('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));

    const element = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };

    function render(payload) {
      sessionsElement.replaceChildren();
      detailElement.replaceChildren();
      metaElement.textContent = payload.kind === 'ready' ? payload.host + ' · ' + payload.sessions.length + ' active · ' + payload.sleeping.length + ' sleeping · ' + payload.history.length + ' history' : '';
      if (payload.kind !== 'ready') {
        const state = element('div', 'state', payload.kind === 'loading' ? 'Loading sessions…' : payload.message);
        sessionsElement.append(state);
        return;
      }
      if (payload.lifecycleError) sessionsElement.append(element('div', 'state', payload.lifecycleError));
      if (payload.sessions.length > 0) sessionsElement.append(element('div', 'section-title', 'Active'));
      for (const session of payload.sessions) {
        const row = element('button', 'session' + (session.id === payload.selectedSessionId ? ' selected' : ''));
        row.type = 'button';
        row.append(element('span', 'dot ' + session.status));
        const copy = element('span');
        copy.append(element('span', 'session-name', session.name));
        copy.append(element('div', 'session-path', session.projectPath));
        row.append(copy, element('span', 'meta', session.status));
        row.addEventListener('click', () => vscode.postMessage({ type: 'select', sessionId: session.id }));
        sessionsElement.append(row);
      }
      const appendDormant = (label, bucket, sessions) => {
        if (sessions.length === 0) return;
        sessionsElement.append(element('div', 'section-title', label + ' (' + sessions.length + ')'));
        for (const session of sessions) {
          const row = element('div', 'dormant');
          const copy = element('span');
          copy.append(element('div', 'session-name', session.displayName));
          copy.append(element('div', 'session-path', session.projectPath));
          const actions = element('span', 'dormant-actions');
          const wake = element('button', '', 'Wake');
          wake.addEventListener('click', () => vscode.postMessage({ type: 'wake', sessionId: session.sessionId }));
          actions.append(wake);
          if (bucket === 'sleeping') {
            const history = element('button', 'secondary', 'History');
            history.addEventListener('click', () => vscode.postMessage({ type: 'moveHistory', sessionId: session.sessionId }));
            actions.append(history);
          }
          row.append(copy, actions);
          sessionsElement.append(row);
        }
      };
      appendDormant('Sleeping', 'sleeping', payload.sleeping);
      appendDormant('History', 'history', payload.history);
      if (payload.sessions.length === 0) {
        if (payload.sleeping.length === 0 && payload.history.length === 0) {
          sessionsElement.append(element('div', 'state', 'No sessions found'));
        }
        detailElement.append(element('div', 'state', 'No active windows were found in tmux session ' + payload.tmuxSession + '.'));
        return;
      }
      const selected = payload.sessions.find((session) => session.id === payload.selectedSessionId) || payload.sessions[0];
      detailElement.append(element('h2', '', selected.name));
      detailElement.append(element('div', 'meta', selected.activitySummary || 'Agent session'));
      const fields = [
        ['Status', selected.status],
        ['Project', selected.projectPath],
        ['Window', selected.tmuxWindow],
        ['Agent', selected.agentType || 'terminal'],
        ['Host', selected.host || payload.host],
      ];
      const list = element('dl', 'detail-grid');
      for (const [label, value] of fields) {
        list.append(element('dt', '', label), element('dd', '', value));
      }
      detailElement.append(list);
      const actions = element('div', 'actions');
      const terminal = element('button', '', 'Open terminal');
      terminal.addEventListener('click', () => vscode.postMessage({ type: 'openTerminal', sessionId: selected.id }));
      const project = element('button', 'secondary', 'Add project to workspace');
      project.addEventListener('click', () => vscode.postMessage({ type: 'openProject', sessionId: selected.id }));
      const file = element('button', 'secondary', 'Open file…');
      file.addEventListener('click', () => vscode.postMessage({ type: 'openFile', sessionId: selected.id }));
      const hibernate = element('button', 'secondary', 'Hibernate');
      hibernate.addEventListener('click', () => vscode.postMessage({ type: 'hibernate', sessionId: selected.id }));
      const close = element('button', 'secondary', 'Close');
      close.addEventListener('click', () => vscode.postMessage({ type: 'close', sessionId: selected.id }));
      actions.append(terminal, project, file, hibernate, close);
      detailElement.append(actions);
    }

    window.addEventListener('message', (event) => {
      if (event.data?.type === 'state') render(event.data);
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`
}
