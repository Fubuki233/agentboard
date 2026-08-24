# Codex App Server and the structured interface

Agentboard uses **Codex App Server** for new local Codex sessions by default. The backend starts `codex app-server --stdio`, keeps the Codex thread attached to the Agentboard session, and sends structured conversation events to the browser. The browser renders those events as a conversation instead of placing the native Codex TUI inside xterm.

<p align="center">
  <img src="../assets/agentboard-workspace.png" alt="Agentboard desktop workspace showing a structured Codex App Server conversation" width="100%" />
</p>

## App Server or Legacy TUI?

| | App Server | Legacy TUI |
| --- | --- | --- |
| Interface | Structured conversation | Native Codex terminal in xterm |
| Streaming | Paints every received text delta immediately | Streams terminal output |
| Activity | Separate reasoning, plan, command, tool, and file-change blocks | Native TUI presentation |
| Files | Composer attachment button and Android picker | Terminal-oriented workflows |
| Best for | Normal Agentboard use on desktop and mobile | Extensions or workflows that require terminal-only behavior |

The mode preference applies only when a new **local Codex** session is created. Existing sessions keep their original interface, and remote-host sessions and other agents continue to use the terminal workflow.

## Start an App Server session

1. Open **Settings** and select **App Server** under **Codex Session Mode**, then save. This is already the default on a new installation.
2. Select **New session**, choose the **Codex** command preset, and choose the project directory. The display name is optional.
3. Select **Create**. A structured conversation opens without an xterm canvas or native Codex prompt.

<p align="center">
  <img src="../assets/agentboard-settings.png" alt="Agentboard Settings with App Server selected as the Codex session mode" width="760" />
</p>

Changing **Codex Session Mode** does not convert a running session. Create a new Codex session after changing the preference. To return to the terminal interface, select **Legacy TUI** and create another Codex session.

## Interface tour

| Area | What it shows or does |
| --- | --- |
| Session list | The generated thread title, user rename, current status, and session actions. App Server title events update the card as soon as they arrive. |
| Conversation timeline | User and assistant messages, rendered Markdown, highlighted code, and diffs. Assistant text grows continuously as deltas arrive. |
| Activity blocks | Reasoning, plans, commands, tool calls, and file changes. They start collapsed; expanded content has its own touch and wheel scrolling. |
| Status and controls | The current working/waiting state plus stop and session controls. |
| Composer | The active agent and model, attachments, slash-command suggestions, text input, and send action. The field starts compact and grows only with its content. |

On phones, sessions live in the side drawer instead of a duplicate strip above the conversation. Open the **+** menu beside the compact composer to upload a file or open terminal shortcuts.

<p align="center">
  <img src="../assets/agentboard-mobile.png" alt="Agentboard mobile Codex App Server conversation with a queued message and uploaded file" width="390" />
</p>

## Streaming, queueing, and message states

- Assistant text is appended for every App Server delta; Agentboard does not wait for a paragraph or completed item before displaying it.
- Sending while a turn is active adds the user bubble immediately and labels it **Queued**. The prompt does not disappear while the network request is in flight.
- Agentboard assigns a client message ID and reconciles the optimistic bubble with the later server item. After acceptance or a reply, the queued marker is cleared and the user message remains exactly once.
- A send failure changes the local delivery state instead of silently removing the message.

## Structured output and files

Markdown, labelled or unlabelled fenced code, diffs, and structured tool data use semantic colors inspired by the native Codex TUI. Reasoning and tool activity remain available without competing with the main answer for vertical space.

On desktop, use the paperclip in the composer. On mobile or Android, open **+ → Upload file** to invoke the platform file picker. Selected files are uploaded to the session project and their paths are included with the prompt. The session menu also provides the full file manager for browsing, downloading, renaming, and deleting project files.

## Titles and reconnection

App Server thread-title events update the session list immediately. Explicit Agentboard renames remain supported, while Legacy TUI sessions continue to reuse Codex CLI generated titles and `/rename` names.

Agentboard verifies an existing WebSocket before replacing it and coalesces duplicate focus, online, visibility, and page-resume signals. While a conversation is attached, revision checks detect missed pushes after a suspended phone or browser tab and request an authoritative snapshot only when a gap exists. This keeps normal output fully streamed while repairing missed updates without requiring an app restart.
