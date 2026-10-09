# Systemd User Service

Run agentboard as a persistent systemd user service that starts on boot.

## Prerequisites

- Linux with systemd
- `bun` installed and available in PATH
- `loginctl enable-linger $USER` (allows user services to run without an active session)

## Installation

```bash
# Enable lingering for your user (required for service to run after logout)
loginctl enable-linger $USER

# Run the install script
./systemd/install.sh
```

The install script will:
1. Detect your bun installation path
2. Generate `agentboard.service` with correct paths for your system
3. Configure service restarts to preserve the tmux server and its sessions
4. Give the service `CPUWeight=10000` so the dashboard stays responsive when agents saturate the CPU (see below)
5. Install and start the service

## CPU Priority

Agent panes are started in their own `app.slice/tmux-spawn-*.scope` units,
siblings of `agentboard.service`. Without a weight, `app.slice` has no cpu
controller and Agentboard's threads compete one-for-one with every agent
thread, so a busy machine stalls the event loop for seconds. `CPUWeight=10000`
turns the controller on and gives the service 100x the default share.

For an existing install, apply it without a restart:

```bash
mkdir -p ~/.config/systemd/user/agentboard.service.d
printf '[Service]\nCPUWeight=10000\n' > ~/.config/systemd/user/agentboard.service.d/cpu-priority.conf
systemctl --user daemon-reload
systemctl --user set-property --runtime agentboard.service CPUWeight=10000
```

The weight only ranks Agentboard against other units of the same user. It
does not affect other users or system services such as Docker.

## Commands

```bash
# Check status
systemctl --user status agentboard

# View logs
journalctl --user -u agentboard -f

# Restart after code changes
systemctl --user restart agentboard

# Stop the service
systemctl --user stop agentboard

# Disable (won't start on boot)
systemctl --user disable agentboard
```

## Uninstall

```bash
systemctl --user stop agentboard
systemctl --user disable agentboard
rm ~/.config/systemd/user/agentboard.service
systemctl --user daemon-reload
```
