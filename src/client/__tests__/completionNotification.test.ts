import { afterEach, describe, expect, test } from 'bun:test'
import {
  requestCompletionNotificationPermission,
  sendCompletionNotification,
} from '../utils/completionNotification'

const browserGlobals = globalThis as unknown as { window?: Window }
const originalWindow = browserGlobals.window

afterEach(() => {
  browserGlobals.window = originalWindow
})

describe('completion notifications', () => {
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
})
