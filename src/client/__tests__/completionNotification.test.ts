import { afterEach, describe, expect, mock, test } from 'bun:test'
import {
  configureNativeCompletionNotifications,
  getCompletionNotificationPermissionState,
  requestCompletionNotificationPermission,
  sendCompletionNotification,
  sendFallbackNotificationTest,
  sendWindowsNotificationTest,
  watchCompletionNotificationPermission,
} from '../utils/completionNotification'

const browserGlobals = globalThis as unknown as {
  window?: Window
  Notification?: typeof Notification
}
const originalWindow = browserGlobals.window
const originalNotification = browserGlobals.Notification
const originalFetch = globalThis.fetch

afterEach(() => {
  browserGlobals.window = originalWindow
  browserGlobals.Notification = originalNotification
  globalThis.fetch = originalFetch
})

describe('completion notifications', () => {
  test('requests browser permission only from an explicit call and sends the fallback test', async () => {
    let permission: NotificationPermission = 'default'
    let permissionRequests = 0
    const notifications: Array<{ title: string; body?: string }> = []
    class FakeNotification {
      static get permission() {
        return permission
      }

      static async requestPermission(): Promise<NotificationPermission> {
        permissionRequests += 1
        permission = 'granted'
        return permission
      }

      constructor(title: string, options?: NotificationOptions) {
        notifications.push({ title, body: options?.body })
      }
    }
    browserGlobals.window = {} as Window
    browserGlobals.Notification = FakeNotification as unknown as typeof Notification

    expect(getCompletionNotificationPermissionState()).toBe('default')
    expect(permissionRequests).toBe(0)
    expect(await requestCompletionNotificationPermission()).toBe(true)
    expect(permissionRequests).toBe(1)
    expect(getCompletionNotificationPermissionState()).toBe('granted')
    expect(await sendFallbackNotificationTest('Test title', 'Test body')).toBe(true)
    expect(notifications).toEqual([{ title: 'Test title', body: 'Test body' }])
  })

  test('uses the native WebView bridge when available', async () => {
    const messages: string[] = []
    browserGlobals.window = {
      ReactNativeWebView: {
        postMessage: (message: string) => messages.push(message),
      },
    } as unknown as Window

    expect(await requestCompletionNotificationPermission()).toBe(true)
    expect(await sendCompletionNotification({
      sessionId: 'session-1',
      title: 'Implement localization',
      body: 'Language selection and Expo packaging are complete.',
    })).toBe(true)

    expect(JSON.parse(messages[0])).toEqual({
      type: 'agentboard:completion',
      payload: {
        sessionId: 'session-1',
        title: 'Implement localization',
        body: 'Language selection and Expo packaging are complete.',
      },
    })
  })

  test('explains when browser notifications are blocked by an insecure origin', async () => {
    class FakeNotification {
      static permission: NotificationPermission = 'default'
    }
    browserGlobals.window = { isSecureContext: false } as Window
    browserGlobals.Notification = FakeNotification as unknown as typeof Notification

    expect(getCompletionNotificationPermissionState()).toBe('insecure')
    expect(await requestCompletionNotificationPermission()).toBe(false)
  })

  test('keeps an already-granted Edge permission usable when secure-context reporting is stale', async () => {
    class FakeNotification {
      static permission: NotificationPermission = 'granted'

      constructor() {}
    }
    browserGlobals.window = { isSecureContext: false } as Window
    browserGlobals.Notification = FakeNotification as unknown as typeof Notification

    expect(getCompletionNotificationPermissionState()).toBe('granted')
    expect(await requestCompletionNotificationPermission()).toBe(true)
  })

  test('re-requests a denied permission from an explicit user action', async () => {
    let permissionRequests = 0
    class FakeNotification {
      static permission: NotificationPermission = 'denied'

      static async requestPermission(): Promise<NotificationPermission> {
        permissionRequests += 1
        this.permission = 'granted'
        return this.permission
      }
    }
    browserGlobals.window = {} as Window
    browserGlobals.Notification = FakeNotification as unknown as typeof Notification

    expect(await requestCompletionNotificationPermission()).toBe(true)
    expect(permissionRequests).toBe(1)
    expect(getCompletionNotificationPermissionState()).toBe('granted')
  })

  test('refreshes permission when the browser regains focus after site settings change', () => {
    let permission: NotificationPermission = 'denied'
    let focusListener: (() => void) | undefined
    class FakeNotification {
      static get permission() {
        return permission
      }
    }
    browserGlobals.window = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === 'focus' && typeof listener === 'function') {
          focusListener = () => listener(new Event('focus'))
        }
      },
      removeEventListener: (type: string) => {
        if (type === 'focus') focusListener = undefined
      },
    } as unknown as Window
    browserGlobals.Notification = FakeNotification as unknown as typeof Notification
    const states: string[] = []

    const stop = watchCompletionNotificationPermission((state) => states.push(state))
    expect(states).toEqual(['denied'])

    permission = 'granted'
    focusListener?.()
    expect(states).toEqual(['denied', 'granted'])

    stop()
    expect(focusListener).toBeUndefined()
  })

  test('configures native background delivery and avoids a foreground duplicate', async () => {
    const configurations: Array<{ enabled: boolean; systemUser: string }> = []
    const messages: string[] = []
    browserGlobals.window = {
      ReactNativeWebView: {
        postMessage: (message: string) => messages.push(message),
        configureCompletionNotifications: (enabled: boolean, systemUser: string) => {
          configurations.push({ enabled, systemUser })
        },
      },
    } as unknown as Window

    expect(configureNativeCompletionNotifications(true, 'alice')).toBe(true)
    expect(await sendCompletionNotification({
      sessionId: 'session-background',
      title: 'Background completion',
      body: 'Delivered by the native service.',
    })).toBe(true)

    expect(configurations).toEqual([{ enabled: true, systemUser: 'alice' }])
    expect(messages).toEqual([])
  })

  test('uses the frontend browser notification before the server fallback', async () => {
    const notifications: Array<{ title: string; body?: string }> = []
    class FakeNotification {
      static permission: NotificationPermission = 'granted'

      constructor(title: string, options?: NotificationOptions) {
        notifications.push({ title, body: options?.body })
      }
    }
    browserGlobals.window = {} as Window
    browserGlobals.Notification = FakeNotification as unknown as typeof Notification
    const fetchMock = mock(async () => new Response(JSON.stringify({ delivered: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    expect(await sendCompletionNotification({
      sessionId: 'session-browser',
      systemUser: 'alice',
      title: 'Frontend notification',
      body: 'Delivered directly by the browser.',
    })).toBe(true)

    expect(notifications).toEqual([{
      title: 'Frontend notification',
      body: 'Delivered directly by the browser.',
    }])
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  test('falls back to the server-side Windows notification bridge', async () => {
    browserGlobals.window = {} as Window
    const fetchMock = mock(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      JSON.stringify({ delivered: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    expect(await sendCompletionNotification({
      sessionId: 'session-2',
      systemUser: 'alice',
      title: 'Windows notification',
      body: 'Native delivery is complete.',
    })).toBe(true)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/notifications/completion')
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(options.body))).toEqual({
      sessionId: 'session-2',
      systemUser: 'alice',
    })
  })

  test('reports whether the Windows notification test was delivered', async () => {
    const fetchMock = mock(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      JSON.stringify({ delivered: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    expect(await sendWindowsNotificationTest('zh-CN')).toEqual({
      available: true,
      delivered: true,
      reason: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(options.body))).toEqual({ language: 'zh-CN' })
  })

})
