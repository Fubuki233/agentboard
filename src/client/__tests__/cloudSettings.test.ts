import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  applyCloudSettingsSnapshot,
  createCloudSettingsSnapshot,
  getSettingsClientType,
  saveCloudSettingsNow,
} from '../hooks/useCloudSettings'
import { useSettingsStore } from '../stores/settingsStore'
import { useThemeStore } from '../stores/themeStore'

const originalNavigator = globalThis.navigator
const originalFetch = globalThis.fetch

beforeEach(() => {
  useSettingsStore.setState({
    selectedSystemUser: 'zyh',
    sessionSortMode: 'created',
    fontSize: 13,
    systemUserPaths: {
      zyh: {
        defaultProjectDir: '/home/zyh/code',
        lastProjectPath: '/home/zyh/code/project',
        recentPaths: ['/home/zyh/code/project'],
      },
      sr: {
        defaultProjectDir: '/home/sr/work',
        lastProjectPath: null,
        recentPaths: [],
      },
    },
  })
  useThemeStore.setState({ theme: 'dark' })
})

afterEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  })
  globalThis.fetch = originalFetch
})

describe('cloud settings', () => {
  test('snapshots one Linux user without persisting the active-user selector', () => {
    const snapshot = createCloudSettingsSnapshot('zyh')

    expect(snapshot.settings.selectedSystemUser).toBeUndefined()
    expect(snapshot.settings.systemUserPaths).toBeUndefined()
    expect(snapshot.pathPreferences).toEqual({
      defaultProjectDir: '/home/zyh/code',
      lastProjectPath: '/home/zyh/code/project',
      recentPaths: ['/home/zyh/code/project'],
    })
  })

  test('applies cloud preferences only to the scoped Linux user', async () => {
    const applied = await applyCloudSettingsSnapshot({
      settings: {
        sessionSortMode: 'status',
        fontSize: 16,
        selectedSystemUser: 'attacker',
        setFontSize: 'not-a-function',
      },
      pathPreferences: {
        defaultProjectDir: '/home/zyh/cloud',
        lastProjectPath: '/home/zyh/cloud/project',
        recentPaths: ['/home/zyh/cloud/project'],
      },
      theme: 'light',
      language: 'en',
    }, 'zyh')

    expect(applied).toBe(true)
    const state = useSettingsStore.getState()
    expect(state.sessionSortMode).toBe('status')
    expect(state.fontSize).toBe(16)
    expect(state.selectedSystemUser).toBe('zyh')
    expect(typeof state.setFontSize).toBe('function')
    expect(state.systemUserPaths.zyh.defaultProjectDir).toBe('/home/zyh/cloud')
    expect(state.systemUserPaths.sr.defaultProjectDir).toBe('/home/sr/work')
    expect(useThemeStore.getState().theme).toBe('light')
  })

  test('restores built-in presets missing from an older cloud profile', async () => {
    const applied = await applyCloudSettingsSnapshot({
      settings: {
        commandPresets: [
          { id: 'claude', label: 'Claude', command: 'claude', isBuiltIn: true, agentType: 'claude' },
          { id: 'codex', label: 'Codex', command: 'codex', isBuiltIn: true, agentType: 'codex' },
          { id: 'pi', label: 'Pi', command: 'pi', isBuiltIn: true, agentType: 'pi' },
        ],
        defaultPresetId: 'codex',
      },
    }, 'zyh')

    expect(applied).toBe(true)
    expect(useSettingsStore.getState().commandPresets).toContainEqual({
      id: 'terminal',
      label: 'Terminal',
      command: 'exec "${SHELL:-/bin/sh}" -i',
      isBuiltIn: true,
    })
    expect(useSettingsStore.getState().defaultPresetId).toBe('codex')
  })

  test('separates mobile browsers from web clients', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Linux; Android 15) Mobile' },
    })
    expect(getSettingsClientType()).toBe('mobile')

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome' },
    })
    expect(getSettingsClientType()).toBe('web')
  })

  test('saves the current profile with its Linux user and client scope', async () => {
    const requests: Array<{ url: string; body: unknown }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)) as unknown,
      })
      return new Response('{}', { status: 200 })
    }) as typeof fetch

    await saveCloudSettingsNow('zyh', 'alice')

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      url: '/api/user-settings',
      body: {
        systemUser: 'zyh',
        clientType: 'web',
        settings: {
          pathPreferences: { defaultProjectDir: '/home/zyh/code' },
        },
      },
    })
  })
})
