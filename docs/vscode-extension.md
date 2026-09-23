# VS Code Remote SSH Extension Architecture

## Runtime model

The extension declares `extensionKind: workspace`, so VS Code runs it on the Remote SSH host. The extension uses the current SSH identity and environment directly:

```text
VS Code UI ── Remote Extension Host ── tmux session
                    ├── remote filesystem
                    ├── ~/.agentboard/agentboard.db
                    ├── ~/.codex/state_5.sqlite (optional titles)
                    └── integrated terminal
```

There is no HTTP/WebSocket connection, Agentboard authentication, cookie storage, Unix-user selector, or nested SSH connection.

## Reuse inventory

| Existing surface | Source | Reuse decision |
| --- | --- | --- |
| Session and status contracts | `src/shared/types.ts` | Reused as bundled type-only imports |
| Status inference | `src/server/statusInference.ts` | Reused; visible pane changes and permission prompts drive status |
| Agent detection | `src/server/agentDetection.ts` | Reused for Claude, Codex, and Pi detection |
| Codex TUI metadata | `src/server/codexTuiMetadata.ts` | Reused for model and reasoning metadata |
| Session history and lifecycle conventions | `src/server/SessionManager.ts`, `src/server/SessionRegistry.ts` | Reused through a small packaged Bun/SQLite helper without starting the backend |
| Session list | `src/client/components/SessionList.tsx` | Behavior reused; DOM replaced by native TreeView |
| Display titles | `src/server/codexThreadTitles.ts`, registry display-name rules | Reused for tracked sessions; Codex thread titles replace generated fallback names |
| Completion notifications | `src/client/utils/completionNotification.ts`, `src/server/windowsNotification.ts` | Reused as the `working -> waiting` transition, delivered through VS Code notifications |
| Terminal | `src/client/components/Terminal.tsx` | Replaced by a native integrated terminal that starts `tmux attach-session`; VS Code owns selection and copy behavior |
| File preview | `src/client/components/FilePreviewModal.tsx` | Replaced by VS Code's native file picker and editor preview |
| New-session workflow | Existing tmux creation, name generation, and agent command normalization | Reused behind native VS Code folder and command prompts |

## Components

- `LocalSessionSource`: executes `tmux list-windows`, `display-message`, and `capture-pane` with argument arrays and timeouts, then merges tracked titles and dormant sessions from SQLite.
- `session-db-helper.ts`: packaged Bun helper for read-only history discovery and transactional hibernate, close, wake, and move-to-history actions. It invokes tmux with argument arrays and stable session/window identifiers.
- `AgentboardSessionProvider`: polling state, loading/empty/error states, native TreeView nodes, and stable command-target resolution against the latest snapshot.
- `SessionCreator`: creates a window in the configured local tmux session, or creates that session when absent, using the existing Agentboard name and command conventions.
- Working, Sleeping, and History TreeView groups contain a second project-path level. Project folders and sessions share a deterministic icon color, with collision avoidance across the visible workspaces.
- `DashboardPanel`: CSP-restricted workbench Webview. Dynamic values are inserted with DOM `textContent`.
- `SessionTerminalManager`: reuses an integrated terminal per tmux window. Before attaching, it writes tmux history into VS Code scrollback, then creates a unique `-ws-vscode-` grouped session that shares panes but keeps the current-window pointer independent from every other client. Mouse mode is disabled only for that grouped client so VS Code keeps drag/double-click selection highlighted and applies native Ctrl+C copy semantics. The existing web discovery filter treats this as an internal client session.
- New and resumed agent commands append an interactive-shell fallback. Ctrl+C can interrupt or exit the agent without destroying the underlying tmux window, while command normalization strips the fallback before agent detection and resume-flag parsing.
- Sleeping and History TreeItems bind directly to wake-and-open, so restoring an old session does not require a context-menu round trip.
- New-session opening uses the created tmux window ID as an immediate fallback if the first status refresh has not observed the window yet.
- `CompletionNotifier`: emits a native VS Code notification only when an existing session changes from working to waiting.
- `agentboard.openFile`: uses the native remote file picker; command-provided paths can still resolve relative to a selected project and target a one-based line and column.

## Error handling

| Operation | Empty | Invalid/missing dependency | Missing path | Timeout/runtime error |
| --- | --- | --- | --- | --- |
| Session refresh | Names the configured empty tmux session | Explains that remote `tmux` is unavailable | N/A | Retry TreeItem and notification |
| History/lifecycle | Active windows remain visible | Explains that Bun or the database is unavailable | Names the configured database path | Operation notification; failed tmux mutations roll database flags back |
| Open terminal | Session picker explains no windows exist | VS Code reports terminal launch failure | Project is used only as terminal cwd | Terminal remains managed by VS Code |
| Open project/file | N/A | N/A | Explicit remote path message | VS Code filesystem fallback |
| Create session | Cancel leaves state unchanged | Explains when remote `tmux` is unavailable | Native picker validates a readable directory | Progress notification and actionable tmux error |

## Verification notes

- Lifecycle tests use an isolated tmux socket and temporary SQLite database; they never target the user's live `agentboard` session.
- The extension can be packaged and installed without the Agentboard HTTP service.
- A final visual smoke test still requires installing the VSIX into a desktop VS Code Remote SSH extension host.
