# Completion notifications

Agentboard sends a system notification whenever an agent finishes a work cycle. The title uses the Codex/agent session title, and the body summarizes the latest terminal output. ANSI control sequences and common terminal chrome are removed from the summary.

## Enable notifications

Open **Settings → Notifications** and enable **Completion Notification**. The setting is saved in the current browser and is enabled by default. When browser permission has not been decided yet, select **Allow browser notifications** to request it from an explicit user action. If permission was previously denied, re-enable notifications in the browser's site settings.

When Agentboard runs in WSL, it first uses Windows PowerShell to display a native Windows taskbar notification. No browser permission is required for that channel. Set `AGENTBOARD_WINDOWS_NOTIFICATIONS=false` to disable it, or set `AGENTBOARD_WINDOWS_POWERSHELL` to a custom `powershell.exe` path. If the bridge is unavailable, Agentboard falls back to the browser/PWA notification API when permission has been granted. The **Test** action follows the same order and reports which channel was used.

The native Android app starts its own foreground listener while completion notifications are enabled. It can therefore receive server completion events while the WebView is paused in the background; a low-priority ongoing notification indicates that the listener is active. See the [Android build guide](android-build.md#background-completion-notifications) for permissions, encrypted connection state, and force-stop behavior.

Browser/PWA and Windows delivery still require a connected page to observe the completed work cycle. The server deduplicates repeated Windows completion notifications from multiple browser tabs for 15 seconds. Android background events carry stable IDs and are reconciled independently, so the foreground page and native listener do not display duplicates.
