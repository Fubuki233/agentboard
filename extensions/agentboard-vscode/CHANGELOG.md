# Changelog

## 0.1.21

- Remove JSONL conversation-log preloading from native terminals. It could
  consume scrollback and displace actual tmux output in long-running sessions.

## 0.1.20

- Replace the fixed 128-line terminal attachment padding with the current
  terminal height plus four rows, preventing a large empty gap after switching
  Agentboard terminal tabs while still protecting recent text from redraws.

## 0.1.19

- Use tmux's empty window target (`agentboard:`) for every new or restored
  window. This asks tmux to choose the next unused index atomically and avoids
  the current-window collision reported as `index N in use`.

## 0.1.18

- Preserve active session titles and lifecycle associations when an existing
  Agentboard database record still refers to a tmux window index instead of its
  stable `@window-id`.
- Discover Bun from the remote user's standard `~/.bun/bin` install as well as
  the extension-host `PATH`, so Sleeping and History remain available in Remote
  SSH hosts whose VS Code server has a reduced environment.
- Preload the tracked Codex/Claude conversation log into the native terminal
  scrollback before the current tmux screen. This retains inspectable context
  when a fullscreen TUI has overwritten tmux's visual scrollback with redraws.

## 0.1.17

- Protect recent preloaded history from tmux's initial screen redraw by moving
  it above a padded live screen before the attachment starts.

## 0.1.16

- Populate native VS Code scrollback from up to 100,000 existing tmux history
  lines before attaching a session, rather than showing only its last screen.

## 0.1.15

- Raise VS Code integrated-terminal scrollback to 100,000 lines so its
  viewable context matches Agentboard's tmux history limit.

## 0.1.14

- Force `TERM=agentboard-vscode` through the POSIX `env` launcher because
  VS Code may omit `TerminalOptions.env` for a direct tmux shell path.

## 0.1.13

- Reuse the installed terminal entry immediately and allow enough time for the
  one-time `tic` installation on slower remote filesystems.

## 0.1.12

- Restore ordinary VS Code terminal interaction for Agentboard sessions:
  unmodified wheel scrolling, persistent drag/double-click selection, and
  Ctrl/Cmd+C copy all work without tmux copy mode or a custom Webview.
- Install a small `agentboard-vscode` terminfo entry that disables only tmux's
  outer alternate screen; tmux applications keep their normal capabilities.
- Preserve compatibility for already-open legacy terminal tabs until they are
  closed and reopened.

## 0.1.11

- Superseded by 0.1.12.

## 0.1.10

- Superseded by 0.1.12.

## 0.1.9

- Remove the temporary custom Webview terminal and restore native VS Code
  integrated-terminal attachment.
- Temporarily used `mouse off` for native VS Code selection. Superseded by
  0.1.10 because VS Code maps wheel input to history keys in tmux's alternate
  screen when mouse reporting is disabled.

## 0.1.8

- Open sessions in an Agentboard xterm workbench tab instead of VS Code's
  integrated terminal, while keeping tmux as the local session layer.
- Share browser and VS Code drag selection, double-click selection, persistent
  highlighting, Ctrl/Cmd+C copy, and right-click paste behavior.
- Bridge the Webview to the remote tmux PTY through a packaged Bun helper; no
  Agentboard backend, login, or additional SSH connection is required.

## 0.1.7

- Pass real tmux session names to `attach-session` and all extension lifecycle
  commands instead of the unsupported leading-`=` target form.

## 0.1.6

- Prevent activation-time orphan cleanup from deleting a terminal group created
  concurrently by the current extension host.

## 0.1.5

- Group Sleeping and History sessions under the same color-coded project-path
  tree used by Working sessions.

## 0.1.4

- Use native VS Code terminal text selection inside extension-owned tmux
  clients, including drag, double-click, persistent highlighting, and Ctrl+C
  copy when a selection exists.
- Keep newly created and resumed tmux windows open in an interactive shell when
  their agent command exits or is interrupted.
- Make Sleeping and History rows wake and open directly on click.
- Open a newly created tmux window immediately even when the first sidebar
  refresh has not discovered it yet.

## 0.1.3

- Make right-click paste in VS Code integrated terminals instead of opening
  the context menu that offers New Terminal.
- Give each visible project path a stable, distinct sidebar icon color and group
  working sessions below their project path.
- Add a sidebar title action that creates a tmux session from a native remote
  folder picker and configurable agent command.

## 0.1.2

- Hide VS Code grouped tmux sessions from Agentboard web discovery.
- Migrate connected legacy groups to the internal prefix and remove only
  unattached extension-owned groups.

## 0.1.1

- Isolate every integrated terminal in its own tmux grouped session so selecting
  a window never changes the current window of other tmux clients.

## 0.1.0

- Add the Agentboard Activity Bar session tree.
- Add a full-width Workbench dashboard.
- Add direct Remote SSH tmux discovery with no backend or authentication dependency.
- Add integrated terminal attachment, remote project workspace, and native file-opening commands.
- Resolve sidebar clicks directly to the selected session instead of reopening the picker.
- Load Agentboard/Codex titles and expose Sleeping and History sections.
- Add hibernate, close, wake, and move-to-history lifecycle actions.
- Add native completion notifications for working-to-waiting transitions.
