import { afterEach, describe, expect, test } from 'bun:test'
import {
  disableAutomaticLogin,
  loadSavedLogin,
  parseSavedLogin,
  saveLogin,
} from '../lib/savedLogin'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  PasswordCredential?: new(data: { id: string; password: string }) => Credential
}
const originalWindow = globalAny.window
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const originalPasswordCredential = Object.getOwnPropertyDescriptor(globalThis, 'PasswordCredential')

afterEach(() => {
  globalAny.window = originalWindow
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else delete (globalThis as { navigator?: Navigator }).navigator
  if (originalPasswordCredential) {
    Object.defineProperty(globalThis, 'PasswordCredential', originalPasswordCredential)
  } else {
    delete globalAny.PasswordCredential
  }
})

describe('saved login', () => {
  test('validates saved credential payloads', () => {
    expect(parseSavedLogin({ username: 'agentboard', password: 'secret' })).toEqual({
      username: 'agentboard',
      password: 'secret',
    })
    expect(parseSavedLogin({ username: '', password: 'secret' })).toBeNull()
    expect(parseSavedLogin({ username: 'agentboard', password: '' })).toBeNull()
    expect(parseSavedLogin({ username: 'u'.repeat(129), password: 'secret' })).toBeNull()
  })

  test('uses encrypted native storage when the Android bridge is available', async () => {
    let saved: [string, string] | null = null
    let cleared = false
    globalAny.window = {
      ReactNativeWebView: {
        postMessage: () => {},
        getSavedLogin: () => JSON.stringify({ username: 'mobile', password: 'secret' }),
        saveLogin: (username: string, password: string) => {
          saved = [username, password]
          return true
        },
        clearSavedLogin: () => { cleared = true },
      },
    } as unknown as Window & typeof globalThis

    expect(await loadSavedLogin()).toEqual({ username: 'mobile', password: 'secret' })
    expect(await saveLogin({ username: 'next', password: 'password' })).toBe(true)
    expect(saved as [string, string] | null).toEqual(['next', 'password'])
    await disableAutomaticLogin()
    expect(cleared).toBe(true)
  })

  test('uses the browser credential manager without localStorage', async () => {
    const stored: Credential[] = []
    let silentAccessPrevented = false
    globalAny.window = {} as Window & typeof globalThis
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        credentials: {
          get: async () => ({ id: 'browser', password: 'secret' }),
          store: async (credential: Credential) => {
            stored.push(credential)
            return credential
          },
          preventSilentAccess: async () => { silentAccessPrevented = true },
        },
      },
    })
    Object.defineProperty(globalThis, 'PasswordCredential', {
      configurable: true,
      value: class {
        id: string
        password: string
        constructor(data: { id: string; password: string }) {
          this.id = data.id
          this.password = data.password
        }
      },
    })

    expect(await loadSavedLogin()).toEqual({ username: 'browser', password: 'secret' })
    expect(await saveLogin({ username: 'operator', password: 'new-secret' })).toBe(true)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ id: 'operator', password: 'new-secret' })
    await disableAutomaticLogin()
    expect(silentAccessPrevented).toBe(true)
  })
})
