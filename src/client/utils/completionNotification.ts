export interface CompletionNotificationPayload {
  sessionId: string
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
