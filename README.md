# Agentboard

[![CI](https://img.shields.io/github/actions/workflow/status/gbasin/agentboard/ci.yml?branch=master&logo=github)](https://github.com/gbasin/agentboard/actions)
[![npm](https://img.shields.io/npm/v/@gbasin/agentboard?logo=npm)](https://www.npmjs.com/package/@gbasin/agentboard)
[![License: MIT](https://img.shields.io/github/license/gbasin/agentboard)](https://github.com/gbasin/agentboard/blob/master/LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/gbasin/agentboard)

Agentboard is a Web GUI for `tmux` that's optimized for agent TUI's (`claude`, `codex`, etc). A lighter-weight, agent-optimized alternative to Blink, Termux, etc.

Run your desktop/server, then connect from your phone or laptop over Tailscale/LAN. You get a shared workspace across devices.

- iOS Safari mobile experience with:
  - Paste support (including images)
  - Touch scrolling, tap-to-click, and long-press selection in fullscreen Claude Code sessions
  - Mobile-friendly copy prompts when browser clipboard writes need a user gesture
  - Virtual arrow keys / d-pad
  - Quick keys toolbar (ctrl, esc, etc.)
- Claude Code fullscreen renderer support by default, with mouse scrolling, click handling, in-app selection, and clipboard forwarding through the browser terminal
- Out-of-the-box log tracking and matching for Claude, Codex, and Pi — auto-matches sessions to active tmux windows, with one-click Wake for Hibernating and History sessions.
- Shows the last user prompt for each session, so you can remember what each agent is working on
- Hibernate sessions to close their tmux window while keeping them visible across restarts for manual Wake

## How It Works

```
┌─────────────┐    SSH     ┌─────────────┐
│ Remote Host ├───────────►│             │   WebSocket   ┌────────────┐
│ (tmux)      │            │  Agentboard ├──────────────►│  Browser   │
└─────────────┘    tmux    │  Server     │               │  (React +  │
┌─────────────┐    CLI     │             │               │  xterm.js) │
│ Local tmux  ├───────────►│  - discover │               └────────────┘
│ sessions    │            │    sessions │
└─────────────┘            │  - parse    │
┌─────────────┐    read    │    agent    │
│ Agent logs  ├───────────►│    logs     │
│ ~/.claude/  │            └─────────────┘
└─────────────┘
```

- **Session discovery** — polls local tmux windows and (optionally) remote hosts over SSH
- **Status inference** — reads pane content and Claude/Codex JSONL logs to determine if each agent is *working*, *waiting for input*, or *asking for permission*
- **Live terminal** — streams I/O through the server so you can interact with any session from any device
- **Hibernating and History sessions** — keeps dormant agent sessions in the sidebar and wakes them on demand; startup does not auto-wake dormant sessions
- **Persistent sidebar organization** — pin active sessions to the top or move them into a collapsible Hidden section; preferences are stored per selected Unix user in the browser
- **Native Codex titles** — locally indexed Codex sessions reuse the title (or `/rename` name) maintained by Codex CLI instead of an Agentboard-generated number or random name

### Desktop
| Terminal | Sessions | Hibernating |
| :---: | :---: | :---: |
| <img src="assets/desktop.png" alt="Terminal" height="400"/> | <img src="assets/sessions.png" alt="Sessions" height="400"/> | <img src="assets/pins.png" alt="Hibernating" height="400"/> |

### Mobile
| Terminal | Controls |
| :---: | :---: |
| <img src="assets/mobile.jpeg" alt="Terminal" height="400"/> | <img src="assets/mobile-controls.jpeg" alt="Controls" height="400"/> |

## Requirements

- tmux (`brew install tmux` / `apt install tmux`)
- [Tailscale](https://tailscale.com/download) (recommended) or any network path to your machine

## Install

### Homebrew

```bash
brew tap gbasin/tap
brew install agentboard
agentboard
```

### npm

```bash
npm install -g @gbasin/agentboard
agentboard
```

Or run directly:

```bash
npx @gbasin/agentboard
```

Then open `http://localhost:4040`. Remote-device access requires the authentication setup below.

For persistent deployment, see [systemd/README.md](systemd/README.md) (Linux) or [launchd/README.md](launchd/README.md) (macOS).

### Localization, Android, and notifications

- The web UI supports English and Simplified Chinese. Choose a language on the Login or Settings screen; the choice is stored only in that browser and is independent of the selected Unix user.
- A thin Expo Android client lives in `apps/mobile`. It reuses the hosted Agentboard UI through a same-origin WebView and keeps the selected server address in device secure storage.
- When a session changes from `working` to `waiting`, Agentboard can send a system notification whose title is the session title and whose body is a sanitized summary of the latest pane output. Enable or disable this under Settings → Notifications.
- [Android build guide](docs/android-build.md) · [Completion notifications](docs/notifications.md) · [中文说明](README.zh-CN.md)

### From source

Requires **Bun 1.3.14+** (see [Troubleshooting](#troubleshooting)).

```bash
bun install
bun run dev
```

Open `http://<your-machine>:5173` (Vite dev server). In production, UI is served from the backend port (default 4040).

Production:

```bash
bun run build
bun run start
```

For persistent deployment, see [systemd/README.md](systemd/README.md) (Linux) or [launchd/README.md](launchd/README.md) (macOS).

## Dependency Risk Scanner

Use the built-in scanner to report security and maintenance risk for direct dependencies:

```bash
bun run deps:risk
```

Machine-readable output:

```bash
bun run deps:risk:json
```

Policy:

- Security risk comes from `bun audit --json` findings and is aggregated by severity (`low`, `moderate`, `high`, `critical`).
- Maintenance risk comes from `bun outdated` and classifies version lag as `major`, `minor`, or `patch` behind latest.
- Local default threshold is `high` (`high` + `critical` fail).
- CI enforces security threshold breaches at `critical` only (`bun run deps:risk:ci`) while existing upstream `high` advisories are tracked; maintenance findings are warnings for prioritization.

You can override the security threshold with `--threshold` (or `DEPENDENCY_RISK_FAIL_ON`):

```bash
bun run deps:risk -- --threshold moderate
```

## Keyboard Shortcuts

| Action | Mac | Windows/Linux |
|--------|-----|---------------|
| Previous session | `Ctrl+Option+[` | `Ctrl+Shift+[` |
| Next session | `Ctrl+Option+]` | `Ctrl+Shift+]` |
| Jump to session 1-9 | `Ctrl+Option+1..9` | `Ctrl+Shift+1..9` |
| New session | `Ctrl+Option+N` | `Ctrl+Shift+N` |
| Kill session | `Ctrl+Option+X` | `Ctrl+Shift+X` |

## Environment

```
PORT=4040
HOSTNAME=127.0.0.1
TMUX_SESSION=agentboard
REFRESH_INTERVAL_MS=5000
DISCOVER_PREFIXES=work,external
ALLOW_KILL_EXTERNAL_PREFIXES=codex-
# ALLOW_KILL_EXTERNAL=true
PRUNE_WS_SESSIONS=true
AGENTBOARD_PREFER_WINDOW_NAME=false
TERMINAL_MODE=pty
AGENTBOARD_CLAUDE_NO_FLICKER=true
AGENTBOARD_TMUX_SET_CLIPBOARD=true
AGENTBOARD_TMUX_SYNC=true
TERMINAL_MONITOR_TARGETS=true
VITE_ALLOWED_HOSTS=nuc,myserver
AGENTBOARD_DB_PATH=~/.agentboard/agentboard.db
AGENTBOARD_INACTIVE_MAX_AGE_HOURS=24
AGENTBOARD_EXCLUDE_PROJECTS=<empty>,/workspace
AGENTBOARD_HOST=blade
AGENTBOARD_SYSTEM_USERS=zyh,sr,mzt
AGENTBOARD_SYSTEM_USER_SSH_HOST=127.0.0.1
AGENTBOARD_SYSTEM_USER_SSH_PORT=22
AGENTBOARD_SYSTEM_USER_SSH_OPTS=-o StrictHostKeyChecking=yes
AGENTBOARD_REMOTE_HOSTS=mba,carbon,worm
AGENTBOARD_REMOTE_POLL_MS=2000
AGENTBOARD_REMOTE_TIMEOUT_MS=4000
AGENTBOARD_REMOTE_STALE_MS=45000
AGENTBOARD_REMOTE_SSH_OPTS=-o BatchMode=yes -o ConnectTimeout=3
AGENTBOARD_REMOTE_ALLOW_ATTACH=false
AGENTBOARD_REMOTE_ALLOW_CONTROL=false
AGENTBOARD_LOG_WATCH_MODE=watch
AGENTBOARD_PASTE_IMAGE_MAX_BYTES=41943040
AGENTBOARD_AUTH_USERNAME=agentboard
AGENTBOARD_AUTH_PASSWORD_HASH=<argon2id-or-bcrypt-hash>
AGENTBOARD_AUTH_SESSION_HOURS=12
AGENTBOARD_ALLOWED_HOSTS=console.example.com,100.64.0.4
AGENTBOARD_ALLOWED_ORIGINS=https://console.example.com
AGENTBOARD_AUTH_SECURE_COOKIE=true
```

`HOSTNAME` controls which interfaces the server binds to (default `127.0.0.1` for localhost-only). When authentication is configured and Tailscale is detected, the default localhost binding also listens on the detected Tailscale IP. Set `HOSTNAME=0.0.0.0` to listen on all interfaces. A `HOSTNAME` that merely equals the machine hostname is treated as auto-exported by the environment (containers and some CI images do this) and ignored with a warning, keeping the localhost default.

### Authentication and remote access

Agentboard grants shell access as the account running the server. It therefore refuses non-loopback bindings unless password authentication and an explicit Host allowlist are configured; external Host allowlist entries also require authentication when the server itself binds to loopback behind a proxy. With no password hash, it remains usable at `127.0.0.1` but will not create its automatic Tailscale listener.

Generate an Argon2id password hash without putting the password in shell history:

```bash
read -rsp "Agentboard password: " AGENTBOARD_PASSWORD; echo
printf '%s' "$AGENTBOARD_PASSWORD" | bun run auth:hash
unset AGENTBOARD_PASSWORD
```

Set the printed value as `AGENTBOARD_AUTH_PASSWORD_HASH`; plaintext password configuration is deliberately unsupported. For example, direct Tailscale access can use:

```bash
AGENTBOARD_AUTH_USERNAME=agentboard
AGENTBOARD_AUTH_PASSWORD_HASH='$argon2id$...'
```

The detected Tailscale IP is added to the Host allowlist automatically. For a LAN bind or public reverse proxy, also set:

```bash
HOSTNAME=0.0.0.0
AGENTBOARD_ALLOWED_HOSTS=console.example.com,192.0.2.10
AGENTBOARD_ALLOWED_ORIGINS=https://console.example.com
AGENTBOARD_AUTH_SECURE_COOKIE=true
```

`AGENTBOARD_ALLOWED_HOSTS` contains hostnames or IP addresses without ports. `AGENTBOARD_ALLOWED_ORIGINS` contains complete origins and is normally only needed behind a reverse proxy. `AGENTBOARD_AUTH_SECURE_COOKIE` defaults to `true` when Agentboard's built-in TLS is configured; set it explicitly when TLS terminates at a reverse proxy. Login sessions are HttpOnly, SameSite=Strict, stored only in server memory, and default to 12 hours (`AGENTBOARD_AUTH_SESSION_HOURS`, range 0.25–168). Restarting Agentboard signs all devices out.

For direct public-internet exposure, put Agentboard behind HTTPS, restrict inbound traffic where possible, and use a strong unique password. Authentication reduces exposure but does not turn a full shell into a low-risk public service.

### Shared login with isolated Unix users

`AGENTBOARD_SYSTEM_USERS` enables a browser-local server-user selector on both the login and Settings screens. It accepts a comma-separated allowlist of regular Unix usernames; `root` is always rejected. Everyone can keep using the same Agentboard web account, while each browser stores its selected Unix user independently in local storage.

The Agentboard service account reaches non-service users through passwordless localhost SSH, so every selected user gets that Unix account's own home directory, permissions, tmux server, sessions, and sockets. Configure the localhost target with `AGENTBOARD_SYSTEM_USER_SSH_HOST`, `AGENTBOARD_SYSTEM_USER_SSH_PORT`, and optional `AGENTBOARD_SYSTEM_USER_SSH_OPTS`. The service account's public key must be present in each allowed user's `~/.ssh/authorized_keys`.

Session snapshots, live updates, attach/input, creation, rename, and termination are scoped on the server to the WebSocket's selected user. Switching users reconnects the workspace and changes the directory browser, default project directory, recent paths, and new-session target to that user's home. Directory browsing and session creation for a routed user are server-validated to stay inside that user's resolved home directory, including after symlink resolution.

Agent history/hibernate data and Codex CLI title lookup remain available only for the Agentboard service account's locally indexed sessions; other selected users expose their live tmux sessions. Agent credentials are owned by each Unix account and are not copied or modified by Agentboard.

### Sidebar organization and Codex titles

Use an active session's context menu to pin it above the normal active-session list or move it to the collapsible **Hidden** section. Pin and Hide preferences persist in browser local storage, are isolated by selected Unix user, and survive refreshes and later sign-ins on that browser profile. Hidden sessions keep running normally and still surface permission-request counts.

For locally indexed Codex sessions whose current Agentboard label is automatic, Agentboard reads Codex CLI's read-only `~/.codex/state_5.sqlite` index and displays the explicit `/rename` name first, then Codex's generated conversation title. A user-defined Agentboard name always wins. If the Codex index or title is unavailable, the existing Agentboard label is retained.

`DISCOVER_PREFIXES` lets you discover and control windows from other tmux sessions. If unset, all sessions except the managed one are discovered.

Externally-discovered local sessions are protected from UI termination by default. `ALLOW_KILL_EXTERNAL_PREFIXES` enables termination only for tmux session names beginning with one of its comma-separated prefixes (for example, `codex-`). `ALLOW_KILL_EXTERNAL=true` is the broader alternative that enables termination for every external local session. The same rule applies to localhost sessions routed through `AGENTBOARD_SYSTEM_USERS`; externally-discovered sessions on ordinary remote hosts remain protected.

`PRUNE_WS_SESSIONS` removes orphaned `agentboard-ws-*` tmux sessions on startup (set to `false` to disable).

`AGENTBOARD_PREFER_WINDOW_NAME` (default `false`) controls how externally-discovered sessions are labeled. When `false`, the tmux session name is used (more meaningful than auto-renamed window names that follow the running process under tmux `automatic-rename on`). Set to `true` to use the tmux window name when it is non-empty and distinct from the session name — useful when you keep one shared session (e.g. `dev`) with one explicitly-named window per project (`myapp`, `infra`, ...).

`TERMINAL_MODE` selects terminal I/O strategy: `pty` (default, grouped session) or `pipe-pane` (PTY-less, works in daemon/systemd/docker without `-t`).

`AGENTBOARD_CLAUDE_NO_FLICKER` controls how Agentboard launches new Claude Code windows. By default, Agentboard sets `CLAUDE_CODE_NO_FLICKER=1` on newly-created panes so Claude uses its fullscreen renderer with mouse scrolling, click handling, in-app selection, and flat memory usage for long conversations. Set `AGENTBOARD_CLAUDE_NO_FLICKER=0` (or `false`) before starting Agentboard to launch Claude without that env var. Fullscreen rendering requires Claude Code v2.1.89 or later; older Claude Code versions should ignore the env var and use the classic renderer.

Reasons to opt out: fullscreen rendering keeps the conversation in the alternate screen buffer instead of native terminal scrollback, so terminal-level search/copy workflows behave differently; Claude also captures mouse events unless you disable its mouse capture. Inside Claude Code, run `/tui default` to switch a session back to the classic renderer, or launch Claude with `CLAUDE_CODE_DISABLE_MOUSE=1` if you want fullscreen rendering but native mouse selection.

`AGENTBOARD_TMUX_SET_CLIPBOARD` controls whether Agentboard enables tmux's `set-clipboard on` when it attaches. By default it does, so copies made inside a session land in a tmux paste buffer that Agentboard can relay to the browser clipboard (important on iOS Safari, where the async OSC 52 path can't satisfy the user-gesture rule). Because `set-clipboard` is a server-global tmux option, this affects your whole tmux server and is not reverted on disconnect — set `AGENTBOARD_TMUX_SET_CLIPBOARD=0` (or `false`) to leave your tmux configuration untouched.

`AGENTBOARD_TMUX_SYNC` controls whether Agentboard's tmux client advertises synchronized-update support (`tmux -T sync`, tmux 3.2+). By default it does, so tmux wraps redraws in DEC 2026 frame markers and the browser terminal paints each frame atomically instead of tearing during fast fullscreen repaints (e.g. Claude Code's no-flicker renderer). The flag applies only to Agentboard's own client and does not change tmux server options. Set `AGENTBOARD_TMUX_SYNC=0` (or `false`) to disable.

When you open an externally-discovered tmux session, Agentboard attaches through a per-connection session grouped with it (`agentboard-ws-<connection>-x-<session>-<hash>`), so focus in the browser stays independent of your own tmux clients. Two side effects: these derived sessions appear in `tmux ls` while a viewer is attached (they are removed on switch-away and disconnect, and pruned at startup), and killing the raw session keeps its windows alive until the last grouped viewer switches away (tmux keeps a group's windows while any member session exists).

`TERMINAL_MONITOR_TARGETS` (pipe-pane only) polls tmux to detect closed targets (set to `false` to disable).

`VITE_ALLOWED_HOSTS` allows access to the Vite dev server from other hostnames. Useful with Tailscale MagicDNS - add your machine name (e.g., `nuc`) to access the dev server at `http://nuc:5173` from other devices on your tailnet.

All persistent data is stored in `~/.agentboard/`: session database (`agentboard.db`) and logs (`agentboard.log`). Override paths with `AGENTBOARD_DB_PATH` and `LOG_FILE`.

`AGENTBOARD_INACTIVE_MAX_AGE_HOURS` limits History sessions shown in the UI to those with recent activity (default: 24 hours). Older sessions remain in the database but are not displayed or processed for orphan rematch. The env var name is kept for compatibility.

`AGENTBOARD_EXCLUDE_PROJECTS` filters out sessions from specific project directories (comma-separated). Use `<empty>` to exclude sessions with no project path. Useful for hiding automated/spam sessions.

`AGENTBOARD_SKIP_MATCHING_PATTERNS` controls which orphan sessions skip expensive window matching (comma-separated). Defaults: `<codex-exec>` (headless Codex exec sessions), `/private/tmp/*`, `/private/var/folders/*`, `/var/folders/*`, `/tmp/*`. Patterns support trailing `*` for prefix matching. Set to empty string to disable skip matching entirely.

`AGENTBOARD_HOST` sets the host label for local sessions (default: `hostname`).

`AGENTBOARD_REMOTE_HOSTS` enables remote tmux polling over SSH. Provide a comma-separated list of hosts (e.g., `mba,carbon,worm`). Remote sessions show live status (working/waiting/permission) via pane content capture over SSH.

`AGENTBOARD_REMOTE_POLL_MS`, `AGENTBOARD_REMOTE_TIMEOUT_MS`, and `AGENTBOARD_REMOTE_STALE_MS` control remote poll cadence, SSH timeout, and stale host cutoff.

`AGENTBOARD_REMOTE_SSH_OPTS` appends extra SSH options (space-separated).

`AGENTBOARD_REMOTE_ALLOW_ATTACH` enables interactive terminal attach to remote sessions (input, resize, copy-mode). When `false` (default), remote sessions are view-only.

`AGENTBOARD_REMOTE_ALLOW_CONTROL` enables destructive remote session management (create, kill, rename) via the UI. Setting this to `true` implies `REMOTE_ALLOW_ATTACH=true`. Kill and rename are restricted to agentboard-managed sessions — externally-discovered remote sessions cannot be killed or renamed even with control enabled.

`AGENTBOARD_LOG_WATCH_MODE` selects the log detection strategy: `watch` (default) uses `fs.watch` for instant file-change detection, `poll` falls back to periodic directory scanning. Use `poll` if you experience issues with filesystem notifications (e.g., on network-mounted home directories). On Linux, watch mode automatically includes a 15-second fallback poll since `fs.watch({ recursive: true })` has known platform bugs.

`AGENTBOARD_PASTE_IMAGE_MAX_BYTES` caps clipboard image uploads (default 40 MB, enough for full-resolution photos pasted as PNG). Paste uploads are limited to PNG, JPEG, GIF, and WebP images.

**SSH multiplexing (recommended):** Each poll cycle opens SSH connections to every remote host. Enable SSH connection multiplexing to reuse connections and reduce overhead from ~200-500ms to ~5ms per poll. Add to your `~/.ssh/config`:

```
Host *
    ControlMaster auto
    ControlPath ~/.ssh/sockets/%r@%h-%p
    ControlPersist 600
```

Then create the sockets directory: `mkdir -p ~/.ssh/sockets && chmod 700 ~/.ssh/sockets`

## Logging

```
LOG_LEVEL=info                          # debug | info | warn | error (default: info)
LOG_FILE=~/.agentboard/agentboard.log   # default; set empty to disable file logging
```

Console output is pretty-printed in development, JSON in production (`NODE_ENV=production`). File output is always JSON. Set `LOG_FILE=` (empty) to disable file logging.

## Troubleshooting

### "open terminal failed: not a terminal" errors

If you see infinite `open terminal failed: not a terminal` errors, you need to upgrade Bun:

```bash
bun upgrade
```

**Root cause**: Bun versions prior to 1.3.6 had a bug where the `terminal` option in `Bun.spawn()` incorrectly set stdin to `/dev/null` instead of the PTY. Since `tmux attach` requires stdin to be a terminal, it fails immediately. This was fixed in Bun 1.3.6.
