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
  | 'unsupported'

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
  return Notification.permission
}

export async function requestCompletionNotificationPermission(): Promise<boolean> {
  if (getNativeBridge()) return true
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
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

  return showClientNotification(payload)
}

export async function sendWindowsNotificationTest(language: string): Promise<boolean> {
  try {
    const response = await fetch('/api/notifications/windows/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language }),
    })
    if (!response.ok) return false
    const result = await response.json() as { delivered?: boolean }
    return result.delivered === true
  } catch {
    return false
  }
}
