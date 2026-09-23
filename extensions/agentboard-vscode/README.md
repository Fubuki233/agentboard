# Agentboard for VS Code

Agentboard is a workspace extension for VS Code Remote SSH. It runs on the remote extension host, reads that Unix user's tmux session directly, and opens remote projects, files, and tmux windows with native VS Code UI. It does not require the Agentboard HTTP server, login, cookies, or a second SSH connection.

## Features

- Native Activity Bar session tree grouped by permission, working, waiting, and unknown status
- Working sessions grouped under color-coded remote project paths
- Agent and Codex thread titles instead of raw tmux window names
- Collapsible Sleeping and History sections grouped by color-coded project paths and backed by the local Agentboard database
- Direct `tmux list-windows` discovery and visible-pane status detection
- Direct sidebar opening without a second session picker
- One-click integrated terminal attachment with independent tmux focus per VS Code terminal
- Ordinary VS Code terminal interaction: wheel scrolling, unmodified drag and
  double-click selection, persistent highlight, and Ctrl/Cmd+C copying
- 100,000 lines of VS Code terminal scrollback to match tmux history
- Existing tmux pane history is loaded into native VS Code scrollback before
  a terminal attaches
- Right-click paste behavior for the VS Code integrated terminal
- Create a tmux agent session from the sidebar with native remote folder and command prompts
- Agent exit or interruption falls back to an interactive shell without closing the tmux window
- Hibernate, close, wake, and move-to-history session actions
- Click a Sleeping or History session to wake it and open its terminal directly
- VS Code completion notifications with an **Open terminal** action
- Workbench dashboard using VS Code theme tokens
- Add a session project to the current Remote SSH workspace
- Native file picker, editor preview, and line/column navigation for command-provided paths

## Requirements

- Open the remote host using VS Code Remote SSH (or another workspace extension host).
- Install the extension on the remote side when VS Code asks where to install it.
- The remote user must have `tmux` and Bun installed. Bun may be in the
  extension-host `PATH` or the standard `~/.bun/bin` location.
- The remote user must have `tic` (from ncurses terminfo); Agentboard installs
  one private terminal entry at `~/.terminfo/a/agentboard-vscode` on first open.
- The default tmux session is `agentboard`; change `agentboard.tmuxSession` when needed.
- Session titles, Sleeping, History, and lifecycle commands use
  `~/.agentboard/agentboard.db` by default. Override `agentboard.databasePath` when needed.

The extension continues showing active tmux windows if Bun or the database is unavailable,
but it displays a warning and disables database-backed lifecycle/history behavior.
Its temporary grouped tmux sessions use Agentboard's internal `-ws-` prefix, so they do
not appear as duplicate sessions in the web interface.

## Development

```bash
bun run typecheck:vscode
bun run test:vscode
bun run build:vscode
code --extensionDevelopmentPath="$PWD/extensions/agentboard-vscode"
```

## Package and install

```bash
bun run package:vscode
code --install-extension extensions/agentboard-vscode/dist/agentboard-vscode.vsix
```

When connected through Remote SSH, use **Install in SSH: _host_** or install the VSIX from the remote Extensions view. The extension is not a browser-only `vscode.dev` extension.
