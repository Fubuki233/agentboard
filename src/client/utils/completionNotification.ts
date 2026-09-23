export interface CompletionNotificationPayload {
  sessionId: string
  systemUser?: string
  title: string
  body: string
}
interface NativeWebViewBridge {
  postMessage: (message: string) => void
  configureCompletionNotifications?: (
    enabled: boolean,
    systemUser: string
  ) => void
}

export type CompletionNotificationPermissionState =
  | NotificationPermission
  | 'native'
  | 'insecure'
  | 'unsupported'

export type WindowsNotificationFailureReason =
  | 'disabled'
  | 'interop-unavailable'
  | 'powershell-unavailable'
  | 'icon-unavailable'
  | 'spawn-failed'
  | 'process-failed'
  | 'request-failed'

export interface WindowsNotificationTestResult {
  available: boolean
  delivered: boolean
  reason: WindowsNotificationFailureReason | null
}

declare global {
  interface Window {
    ReactNativeWebView?: NativeWebViewBridge
  }
}

function getNativeBridge(): NativeWebViewBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return window.ReactNativeWebView
}

export function getCompletionNotificationPermissionState(): CompletionNotificationPermissionState {
  if (getNativeBridge()) return 'native'
  if (typeof Notification === 'undefined') return 'unsupported'
  // An already-granted permission is authoritative. Some Edge/WSL setups
  // report a stale or incomplete secure-context value while still allowing
  // the notification API to deliver to Windows.
  if (Notification.permission === 'granted') return 'granted'
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'insecure'
  return Notification.permission
}

export function watchCompletionNotificationPermission(
  listener: (state: CompletionNotificationPermissionState) => void
): () => void {
  if (typeof window === 'undefined') return () => {}

  let disposed = false
  let permissionStatus: PermissionStatus | undefined
  const emit = () => {
    if (!disposed) listener(getCompletionNotificationPermissionState())
  }
  const handleVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') emit()
  }

  window.addEventListener?.('focus', emit)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  const permissions = typeof navigator !== 'undefined' ? navigator.permissions : undefined
  if (permissions?.query) {
    void permissions.query({ name: 'notifications' as PermissionName }).then((status) => {
      if (disposed) return
      permissionStatus = status
      permissionStatus.addEventListener?.('change', emit)
      emit()
    }).catch(() => {
      // Notification.permission plus focus/visibility events remain the fallback.
    })
  }

  emit()
  return () => {
    disposed = true
    window.removeEventListener?.('focus', emit)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
    permissionStatus?.removeEventListener?.('change', emit)
  }
}

export async function requestCompletionNotificationPermission(): Promise<boolean> {
  if (getNativeBridge()) return true
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  if (typeof window !== 'undefined' && window.isSecureContext === false) return false
  // Always call requestPermission from the explicit user gesture, including
  // when the cached value is `denied`. Chromium normally resolves denied
  // immediately, but Edge can refresh a permission changed in site settings
  // only when the page asks again.
  return (await Notification.requestPermission()) === 'granted'
}

export function configureNativeCompletionNotifications(
  enabled: boolean,
  systemUser: string
): boolean {
  const bridge = getNativeBridge()
  if (typeof bridge?.configureCompletionNotifications !== 'function') return false
  bridge.configureCompletionNotifications(enabled, systemUser)
  return true
}

async function showClientNotification(
  payload: CompletionNotificationPayload
): Promise<boolean> {
  const bridge = getNativeBridge()
  if (bridge) {
    bridge.postMessage(JSON.stringify({
      type: 'agentboard:completion',
      payload,
    }))
    return true
  }

  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return false
  }

  const tag = `agentboard-completion-${payload.sessionId}-${Date.now()}`
  let registration: ServiceWorkerRegistration | undefined
  try {
    registration = typeof navigator !== 'undefined'
      ? await navigator.serviceWorker?.getRegistration?.()
      : undefined
  } catch {
    // A stale or blocked service worker must not prevent the direct browser fallback.
  }
  if (registration) {
    try {
      await registration.showNotification(payload.title, {
        body: payload.body,
        tag,
        data: { sessionId: payload.sessionId },
      })
      return true
    } catch {
      // Browsers can reject a stale service worker registration even after
      // notification permission is granted. Try the page Notification API.
    }
  }

  try {
    new Notification(payload.title, { body: payload.body, tag })
    return true
  } catch {
    return false
  }
}

export function sendFallbackNotificationTest(
  title: string,
  body: string
): Promise<boolean> {
  return showClientNotification({
    sessionId: 'notification-test',
    title,
    body,
  })
}

export async function sendCompletionNotification(
  payload: CompletionNotificationPayload
): Promise<boolean> {
  const nativeBridge = getNativeBridge()
  if (nativeBridge?.configureCompletionNotifications) {
    // The Android foreground service receives the authoritative server event,
    // including while WebView JavaScript is paused. Posting here as well would
    // show the same completion twice while the app is in the foreground.
    return true
  }
  if (nativeBridge) return showClientNotification(payload)

  // On the web, the page owns notification permission and Windows displays
  // the browser's Notification API output in its notification center. Keep
  // the WSL PowerShell bridge as a last-resort fallback only.
  if (await showClientNotification(payload)) return true

  try {
    const response = await fetch('/api/notifications/completion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: payload.sessionId,
        systemUser: payload.systemUser ?? '',
      }),
    })
    if (response.ok) {
      const result = await response.json() as { delivered?: boolean }
      if (result.delivered) return true
    }
  } catch {
    // Fall back to the browser notification API below.
  }

  return false
}

function parseWindowsNotificationFailureReason(
  value: unknown
): WindowsNotificationFailureReason | null {
  switch (value) {
    case 'disabled':
    case 'interop-unavailable':
    case 'powershell-unavailable':
    case 'icon-unavailable':
    case 'spawn-failed':
    case 'process-failed':
      return value
    default:
      return null
  }
}

export async function sendWindowsNotificationTest(
  language: string
): Promise<WindowsNotificationTestResult> {
  try {
    const response = await fetch('/api/notifications/windows/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language }),
    })
    if (!response.ok) {
      return { available: false, delivered: false, reason: 'request-failed' }
    }
    const result = await response.json() as {
      available?: unknown
      delivered?: unknown
      reason?: unknown
    }
    const delivered = result.delivered === true
    return {
      available: result.available === true || delivered,
      delivered,
      reason: parseWindowsNotificationFailureReason(result.reason),
    }
  } catch {
    return { available: false, delivered: false, reason: 'request-failed' }
  }
}
