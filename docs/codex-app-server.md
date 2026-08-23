# Codex App Server mode

Agentboard creates new Codex sessions in **App Server** mode by default. This mode talks to Codex through its structured protocol instead of rendering an xterm terminal. Open **Settings → Codex Session Mode** to select **Legacy TUI** for future sessions when terminal-only compatibility is required.

## Conversation rendering

- Assistant text is appended for every received delta, so responses stream continuously instead of appearing in batches.
- Markdown, fenced and unlabelled code, diffs, and structured tool data use semantic highlighting inspired by the native TUI.
- Reasoning, plans, commands, tools, and file changes start collapsed. Expanded blocks keep their own touch and wheel scrolling.
- The composer shows the active agent and model. Files selected on desktop or Android are uploaded to the session project and their paths are included in the message.

## Titles and queued messages

App Server thread-title events update the session card as soon as they arrive. Explicit renames and legacy Codex index titles remain supported.

When a turn is already active, a new message appears immediately with a **Queued** marker. Agentboard assigns it a client message ID, sends it to the server, and reconciles it with later snapshots. The optimistic queue entry is removed when the corresponding server user item arrives or the assistant answers it, so an answered message is not left in the queue.

## Connection recovery

Agentboard checks whether an existing WebSocket is still healthy before replacing it and coalesces duplicate focus, online, visibility, and page-resume events. Conversation revisions are monitored while attached; if a suspended phone or browser misses a push, the client requests a snapshot from its last known revision. A lightweight periodic revision check repairs cases where no new event reaches the client at all.

These recovery paths preserve the continuous stream when possible and replace it with the authoritative snapshot only when a revision gap is detected.

## Switching modes

Changing the setting affects newly created Codex sessions. Existing App Server sessions continue using the structured renderer, while existing Legacy TUI sessions continue using xterm. Claude, Pi, and other terminal agents are unchanged.
