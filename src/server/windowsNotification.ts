import { existsSync, readFileSync } from 'node:fs'
import { logger } from './logger'

const DEFAULT_DEDUPE_MS = 15_000
const POWERSHELL_CANDIDATES = [
  '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
  '/mnt/d/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
]
const PROCESS_START_PROBE_MS = 250

interface SpawnedNotificationProcess {
  exited: Promise<number>
  unref?: () => void
}

type NotificationSpawner = (args: string[]) => SpawnedNotificationProcess

interface WindowsNotificationOptions {
  executable?: string | null
  iconBase64?: string | null
  dedupeMs?: number
  now?: () => number
  spawn?: NotificationSpawner
}

export type WindowsNotificationFailureReason =
  | 'disabled'
  | 'interop-unavailable'
  | 'powershell-unavailable'
  | 'icon-unavailable'
  | 'spawn-failed'
  | 'process-failed'

export interface WindowsNotificationStatus {
  available: boolean
  reason: WindowsNotificationFailureReason | null
}

export interface WindowsNotificationResult {
  available: boolean
  delivered: boolean
  deduplicated: boolean
  reason: WindowsNotificationFailureReason | null
}

interface PowerShellResolution {
  executable: string | null
  reason: WindowsNotificationFailureReason | null
}

function resolvePowerShellExecutable(): PowerShellResolution {
  if (process.env.AGENTBOARD_WINDOWS_NOTIFICATIONS === 'false') {
    return { executable: null, reason: 'disabled' }
  }
  const configured = process.env.AGENTBOARD_WINDOWS_POWERSHELL?.trim()
  if (configured) return { executable: configured, reason: null }
  if (process.platform === 'win32') {
    return {
      executable: Bun.which('powershell.exe') || 'powershell.exe',
      reason: null,
    }
  }
  const executable = POWERSHELL_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null
  if (!executable) return { executable: null, reason: 'powershell-unavailable' }
  // Do not require /proc/sys/fs/binfmt_misc/WSLInterop here. The registration
  // file is absent in some WSL configurations and restricted environments
  // even when invoking the mounted Windows executable is supported. Let the
  // spawn attempt determine whether interop actually works.
  return { executable, reason: null }
}

function encodeUtf8(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64')
}

function resolveNotificationIcon(): string | null {
  try {
    return readFileSync(new URL('../../icons/agentboard-notification.png', import.meta.url))
      .toString('base64')
  } catch (error) {
    logger.warn('windows_notification_icon_unavailable', {
      message: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

function notificationScript(title: string, body: string, iconBase64: string): string {
  const titleBase64 = encodeUtf8(title.slice(0, 128))
  const bodyBase64 = encodeUtf8(body.slice(0, 1024))
  return `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentboardNativeMethods {
  [DllImport("user32.dll", CharSet = CharSet.Auto)]
  public static extern bool DestroyIcon(IntPtr handle);
}
'@
$title = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${titleBase64}'))
$body = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${bodyBase64}'))
$iconBytes = [Convert]::FromBase64String('${iconBase64}')
$iconStream = New-Object IO.MemoryStream(,$iconBytes)
$bitmap = New-Object Drawing.Bitmap($iconStream)
$iconHandle = $bitmap.GetHicon()
$icon = [Drawing.Icon]::FromHandle($iconHandle)
$notice = New-Object System.Windows.Forms.NotifyIcon
try {
  $notice.Icon = $icon
  $notice.Visible = $true
  $notice.ShowBalloonTip(10000, $title, $body, [System.Windows.Forms.ToolTipIcon]::Info)
  Start-Sleep -Seconds 10
} finally {
  $notice.Visible = $false
  $notice.Dispose()
  $icon.Dispose()
  $bitmap.Dispose()
  $iconStream.Dispose()
  [AgentboardNativeMethods]::DestroyIcon($iconHandle) | Out-Null
}`
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export class WindowsNotificationService {
  private readonly executable: string | null
  private readonly iconBase64: string | null
  private readonly unavailableReason: WindowsNotificationFailureReason | null
  private readonly dedupeMs: number
  private readonly now: () => number
  private readonly spawn: NotificationSpawner
  private readonly deliveredAt = new Map<string, number>()

  constructor(options: WindowsNotificationOptions = {}) {
    const powerShell = options.executable === undefined
      ? resolvePowerShellExecutable()
      : {
          executable: options.executable,
          reason: options.executable === null ? 'powershell-unavailable' as const : null,
        }
    this.executable = powerShell.executable
    this.iconBase64 = options.iconBase64 === undefined
      ? resolveNotificationIcon()
      : options.iconBase64
    this.unavailableReason = powerShell.reason
      ?? (this.iconBase64 === null ? 'icon-unavailable' : null)
    this.dedupeMs = options.dedupeMs ?? DEFAULT_DEDUPE_MS
    this.now = options.now ?? Date.now
    this.spawn = options.spawn ?? ((args) => Bun.spawn(args, {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    }))
  }

  isAvailable(): boolean {
    return this.executable !== null && this.iconBase64 !== null
  }

  status(): WindowsNotificationStatus {
    return {
      available: this.isAvailable(),
      reason: this.isAvailable() ? null : this.unavailableReason,
    }
  }

  async send(key: string, title: string, body: string): Promise<WindowsNotificationResult> {
    if (!this.executable || !this.iconBase64) {
      return {
        available: false,
        delivered: false,
        deduplicated: false,
        reason: this.unavailableReason,
      }
    }

    const now = this.now()
    const previous = this.deliveredAt.get(key)
    if (previous !== undefined && now - previous < this.dedupeMs) {
      return { available: true, delivered: true, deduplicated: true, reason: null }
    }

    try {
      const encoded = encodePowerShell(notificationScript(title, body, this.iconBase64))
      const child = this.spawn([
        this.executable,
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        encoded,
      ])
      child.unref?.()
      let probeTimer: ReturnType<typeof setTimeout> | undefined
      const earlyExit = await Promise.race([
        child.exited.then((exitCode) => ({ exited: true as const, exitCode })),
        new Promise<{ exited: false }>((resolve) => {
          probeTimer = setTimeout(() => resolve({ exited: false }), PROCESS_START_PROBE_MS)
        }),
      ])
      if (probeTimer) clearTimeout(probeTimer)
      if (earlyExit.exited && earlyExit.exitCode !== 0) {
        logger.warn('windows_notification_failed', { exitCode: earlyExit.exitCode })
        return {
          available: true,
          delivered: false,
          deduplicated: false,
          reason: 'process-failed',
        }
      }
      if (!earlyExit.exited) {
        void child.exited.then((exitCode) => {
          if (exitCode !== 0) logger.warn('windows_notification_failed', { exitCode })
        }).catch((error) => {
          logger.warn('windows_notification_failed', {
            message: error instanceof Error ? error.message : String(error),
          })
        })
      }
      this.deliveredAt.set(key, now)
      return { available: true, delivered: true, deduplicated: false, reason: null }
    } catch (error) {
      logger.warn('windows_notification_spawn_failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return {
        available: true,
        delivered: false,
        deduplicated: false,
        reason: 'spawn-failed',
      }
    }
  }
}
