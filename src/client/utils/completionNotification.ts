export interface CompletionNotificationPayload {
  sessionId: string
  systemUser?: string
  title: string
  body: string
}
interface NativeWebViewBridge {
  postMessage: (message: string) => void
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

export async function requestCompletionNotificationPermission(): Promise<boolean> {
  if (getNativeBridge()) return true
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  return (await Notification.requestPermission()) === 'granted'
}

export async function sendCompletionNotification(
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

  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return false
  }

  const tag = `agentboard-completion-${payload.sessionId}-${Date.now()}`
  const registration = await navigator.serviceWorker?.getRegistration?.()
  if (registration) {
    await registration.showNotification(payload.title, {
      body: payload.body,
      tag,
      data: { sessionId: payload.sessionId },
    })
    return true
  }

  new Notification(payload.title, { body: payload.body, tag })
  return true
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
