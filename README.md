# Agentboard

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

[![CI](https://img.shields.io/github/actions/workflow/status/gbasin/agentboard/ci.yml?branch=master&logo=github)](https://github.com/gbasin/agentboard/actions)
[![npm](https://img.shields.io/npm/v/@gbasin/agentboard?logo=npm)](https://www.npmjs.com/package/@gbasin/agentboard)
[![License: MIT](https://img.shields.io/github/license/gbasin/agentboard)](LICENSE)

Agentboard is a web workspace for `tmux`, optimized for Claude Code, Codex, Pi, and other agent TUIs. Run it on your workstation or server, then manage every agent from a desktop browser, phone, PWA, or the native Android app.

<p align="center">
  <img src="assets/agentboard-workspace.png" alt="Agentboard Codex App Server workspace with structured streaming output" width="100%" />
</p>

## Highlights

- **Live agent workspace** — discover local and SSH-hosted tmux windows, stream the terminal, and see working, waiting, and permission states.
- **Native Codex App Server mode** — use structured conversations by default, with true per-delta streaming, semantic TUI-style colors, Markdown/code highlighting, and collapsible reasoning, command, tool, and file-change output. Legacy TUI remains selectable.
- **Useful session titles** — follow App Server thread-title updates immediately, while still reusing Codex CLI generated titles and explicit `/rename` names for legacy sessions.
- **Reliable live updates** — verify healthy sockets before reconnecting, repair missed revisions after a suspended phone or tab, and show queued messages immediately with a clear **Queued** marker until the server accepts or answers them.
- **Shared login, isolated Unix users** — one Agentboard web account can serve several people while each browser selects its own non-root server user. Home directories, tmux servers, sessions, directory browsing, and new-session paths stay isolated.
- **Persistent organization** — pin active sessions or move running work into a collapsible Hidden section. The choice survives refresh and sign-in and is stored per selected Unix user in that browser.
- **Completion notifications** — send a native Windows taskbar notification from WSL with browser/PWA fallbacks, plus an Android foreground listener that remains active while the WebView is backgrounded; browser permission is requested only from the explicit Settings action so the prompt is not silently blocked.
- **Desktop and mobile controls** — keyboard shortcuts, touch-friendly terminal keys, image paste, Android file upload, terminal mouse mode, touchpad/wheel forwarding, and a mobile session drawer without a duplicate top session bar.
- **Session file manager** — open the terminal's three-dot menu to upload, download, browse, rename, or delete files without leaving the current session.
- **English and Simplified Chinese UI** — choose the interface language on the Login or Settings screen; the browser remembers it locally.
- **Hibernation and history** — close a tmux window without losing the session entry, then wake it later.

## Screenshots

| Clean login and automatic backend selection | App Server and browser-local settings |
| --- | --- |
| <img src="assets/agentboard-login.png" alt="Clean Agentboard login with language and server user selectors" /> | <img src="assets/agentboard-settings.png" alt="Agentboard settings with Codex App Server mode and server user preferences" /> |

| Explicit notification permission and fallback | Mobile App Server conversation and upload |
| --- | --- |
| <img src="assets/agentboard-notifications.png" alt="Agentboard browser notification permission and fallback status" /> | <img src="assets/agentboard-mobile.png" alt="Agentboard mobile App Server conversation with file upload" width="300" /> |

## Install

Requirements: `tmux`, plus [Tailscale](https://tailscale.com/download) or another trusted network path for remote access.

```bash
# Homebrew
brew tap gbasin/tap
brew install agentboard
agentboard

# npm
npm install -g @gbasin/agentboard
agentboard

# Or run once
npx @gbasin/agentboard
```

Open `http://localhost:4040`. For a persistent service, see [systemd](systemd/README.md) or [launchd](launchd/README.md).

### From source

Requires Bun 1.3.14 or newer.

```bash
bun install
bun run dev
```

Production: `bun run build && bun run start`.

## Secure remote access

Agentboard exposes a real shell. Non-loopback access therefore requires password authentication and an explicit Host allowlist.

```bash
read -rsp "Agentboard password: " AGENTBOARD_PASSWORD; echo
printf '%s' "$AGENTBOARD_PASSWORD" | bun run auth:hash
unset AGENTBOARD_PASSWORD
```

Store the printed Argon2id hash, never the plaintext password:

```dotenv
AGENTBOARD_AUTH_USERNAME=agentboard
AGENTBOARD_AUTH_PASSWORD_HASH='$argon2id$...'
AGENTBOARD_ALLOWED_HOSTS=console.example.com,100.64.0.4
```

Tailscale is the recommended direct-access path. Use HTTPS, a strong unique password, and restricted inbound traffic for any public deployment.

## Shared login with separate Unix users

Configure an allowlist of regular users. `root` is always rejected.

```dotenv
AGENTBOARD_SYSTEM_USERS=alice,bob
AGENTBOARD_SYSTEM_USER_SSH_HOST=127.0.0.1
AGENTBOARD_SYSTEM_USER_SSH_PORT=22
```

The Agentboard service account needs passwordless localhost SSH access to each listed user. The Login and Settings screens then expose a server-user selector. Each browser stores its own selection, and switching it reloads that Unix user's isolated workspace and home-based path picker.

## File management

Open an active session, select the three-dot menu in the terminal header, then choose **File manager**. The manager opens as a dialog over the terminal and starts in that session's project directory. It supports drag-and-drop uploads up to 200 MB per file, downloads, folders, rename, and delete. File access follows the selected Unix user and cannot leave the session directory.

## Codex App Server mode

App Server is the default for new local Codex sessions. It replaces the terminal canvas with the structured workspace shown above: a conversation timeline, continuously streamed assistant text, highlighted Markdown/code/diffs, collapsible activity blocks, and a compact composer with attachments. Legacy TUI keeps the original Codex terminal for terminal-only extensions and workflows.

| App Server | Legacy TUI |
| --- | --- |
| Structured desktop/mobile conversation; each text delta is painted immediately | Native Codex terminal rendered through xterm |
| Reasoning, plans, commands, tools, and file changes are separate collapsible blocks | Output and interaction follow the native TUI |
| Active-turn follow-ups appear immediately as **Queued** and reconcile to one message | Terminal-native input behavior |

To choose a mode, open **Settings → Codex Session Mode**, save, then create a **New session** with the **Codex** preset. The setting affects only newly created local Codex sessions. See the [App Server and new interface guide](docs/codex-app-server.md) for the desktop/mobile walkthrough, file uploads, titles, streaming, queue states, and reconnection behavior.

## Android APK

The native Kotlin client in `apps/mobile` hosts the existing Agentboard UI in a WebView. Its foreground notification listener receives authenticated completion events even after the WebView is backgrounded or the screen is locked. Address 1 and Address 2 are fixed at build time: startup shows only a progress indicator while probing them, Login automatically uses the fastest reachable backend, and their measured latency appears in Settings. There is no native address bar or free-form address input. Optional saved-login credentials and the background-listener session state are encrypted with Android Keystore; uploads use Android's file picker and downloads use the system Download Manager.

```bash
cd apps/mobile
AGENTBOARD_DEFAULT_URLS='http://lan-host:4040,https://agentboard.example.com' \
./gradlew testDebugUnitTest lintDebug assembleDebug
```

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. GitHub Actions also builds an APK on pushes to `main` or `master`; signing secrets enable an upgradeable release APK. See the [Android build guide](docs/android-build.md).

## Common configuration

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOSTNAME` | HTTP port and bind address; defaults to `4040` and localhost |
| `TMUX_SESSION` | Managed tmux session name; defaults to `agentboard` |
| `AGENTBOARD_SYSTEM_USERS` | Comma-separated non-root Unix user allowlist |
| `AGENTBOARD_SERVER_URLS` | Up to two fixed backend addresses shown and tested by the web UI |
| `DISCOVER_PREFIXES` | Limit discovered external tmux sessions by prefix |
| `ALLOW_KILL_EXTERNAL_PREFIXES` | Allow ending matching external local sessions from the UI |
| `AGENTBOARD_PREFER_WINDOW_NAME=true` | Prefer explicit tmux window names for external sessions |
| `AGENTBOARD_REMOTE_HOSTS` | Comma-separated SSH hosts to monitor |
| `AGENTBOARD_AUTH_*` | Web login, session, cookie, Host, and Origin security settings |

See [.env.example](.env.example) for a ready-to-copy configuration and the source comments for advanced terminal and remote-host options.

## Keyboard shortcuts

| Action | macOS | Windows/Linux |
| --- | --- | --- |
| Previous / next session | `Ctrl+Option+[` / `]` | `Ctrl+Shift+[` / `]` |
| Jump to session 1–9 | `Ctrl+Option+1..9` | `Ctrl+Shift+1..9` |
| New session | `Ctrl+Option+N` | `Ctrl+Shift+N` |
| End session | `Ctrl+Option+X` | `Ctrl+Shift+X` |

## Guides

- [Completion notifications](docs/notifications.md)
- [Codex App Server mode](docs/codex-app-server.md)
- [Android build and signing](docs/android-build.md)
- [PWA installation](docs/pwa-install.md)
- [Linux systemd service](systemd/README.md) · [macOS launchd service](launchd/README.md)

Agentboard is released under the [MIT License](LICENSE).
