# Completion notifications

Agentboard sends a system notification whenever an agent finishes a work cycle. The title uses the Codex/agent session title, and the body summarizes the latest terminal output. ANSI control sequences and common terminal chrome are removed from the summary.

## Enable notifications

Open **Settings → Notifications** and enable **Completion Notification**. The setting is saved in the current browser and is enabled by default. Select **Test** to send a sample notification.

When Agentboard runs in WSL, it first uses Windows PowerShell to display a native Windows taskbar notification. No browser permission is required for that channel. Set `AGENTBOARD_WINDOWS_NOTIFICATIONS=false` to disable it, or set `AGENTBOARD_WINDOWS_POWERSHELL` to a custom `powershell.exe` path. If the bridge is unavailable, Agentboard falls back to the browser/PWA notification API when permission has been granted. The native Android app continues to use Android system notifications.

At least one connected Agentboard client must observe the completed work cycle. The server deduplicates repeated completion notifications from multiple browser tabs for 15 seconds.
