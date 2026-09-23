import { useEffect, useState } from 'react'
import i18n, {
  changeAppLanguage,
  normalizeLanguage,
} from '../i18n'
import {
  getSystemUserPathKey,
  isValidPreset,
  reconcileCommandPresets,
  resolveDefaultPresetId,
  resolveSystemUserPathPreferences,
  useSettingsStore,
} from '../stores/settingsStore'
import { useThemeStore, type Theme } from '../stores/themeStore'
import type { AppLanguage } from '../i18n/resources'
import { safeStorage } from '../utils/storage'

export type SettingsClientType = 'mobile' | 'web'
export type CloudSettingsStatus = 'loading' | 'saving' | 'synced' | 'offline'

interface CloudSettingsSnapshot {
  settings: Record<string, unknown>
  pathPreferences: unknown
  theme: Theme
  language: AppLanguage
}

interface UserSettingsResponse {
  settings: unknown | null
  updatedAt: string | null
}

const EXCLUDED_SETTINGS_KEYS = new Set([
  'selectedSystemUser',
  'systemUserPaths',
  'defaultProjectDir',
  'lastProjectPath',
  'recentPaths',
])

export function getSettingsClientType(): SettingsClientType {
  if (typeof navigator === 'undefined') return 'web'
  const hasNativeBridge = typeof window !== 'undefined' && Boolean(window.ReactNativeWebView)
  return hasNativeBridge || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    ? 'mobile'
    : 'web'
}

export function createCloudSettingsSnapshot(systemUser: string): CloudSettingsSnapshot {
  const state = useSettingsStore.getState()
  const settings: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(state)) {
    if (typeof value !== 'function' && !EXCLUDED_SETTINGS_KEYS.has(key)) {
      settings[key] = value
    }
  }

  return {
    settings,
    pathPreferences: resolveSystemUserPathPreferences(
      state.systemUserPaths,
      systemUser,
      {
        defaultProjectDir: state.defaultProjectDir,
        lastProjectPath: state.lastProjectPath,
        recentPaths: state.recentPaths,
      }
    ),
    theme: useThemeStore.getState().theme,
    language: normalizeLanguage(i18n.resolvedLanguage ?? i18n.language),
  }
}

function isCompatibleSetting(current: unknown, candidate: unknown): boolean {
  if (Array.isArray(current)) return Array.isArray(candidate)
  if (typeof current === 'number') {
    return typeof candidate === 'number' && Number.isFinite(candidate)
  }
  return typeof candidate === typeof current
}

export async function applyCloudSettingsSnapshot(
  value: unknown,
  systemUser: string
): Promise<boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const snapshot = value as Partial<CloudSettingsSnapshot>
  if (!snapshot.settings || typeof snapshot.settings !== 'object' || Array.isArray(snapshot.settings)) {
    return false
  }

  const current = useSettingsStore.getState()
  const next: Record<string, unknown> = {}
  for (const [key, candidate] of Object.entries(snapshot.settings)) {
    if (
      EXCLUDED_SETTINGS_KEYS.has(key) ||
      !(key in current) ||
      typeof current[key as keyof typeof current] === 'function' ||
      !isCompatibleSetting(current[key as keyof typeof current], candidate)
    ) continue
    next[key] = candidate
  }

  if (Array.isArray(next.commandPresets)) {
    const validPresets = next.commandPresets.filter(isValidPreset)
    next.commandPresets = validPresets.length > 0
      ? reconcileCommandPresets(validPresets)
      : current.commandPresets
    next.defaultPresetId = resolveDefaultPresetId(
      next.commandPresets as typeof current.commandPresets,
      typeof next.defaultPresetId === 'string' ? next.defaultPresetId : current.defaultPresetId
    )
  }

  if (snapshot.pathPreferences && typeof snapshot.pathPreferences === 'object') {
    const pathKey = getSystemUserPathKey(systemUser)
    const pathPreferences = resolveSystemUserPathPreferences(
      { [pathKey]: snapshot.pathPreferences as never },
      systemUser
    )
    next.systemUserPaths = {
      ...current.systemUserPaths,
      [pathKey]: pathPreferences,
    }
  }

  useSettingsStore.setState(next)
  if (snapshot.theme === 'dark' || snapshot.theme === 'light') {
    useThemeStore.getState().setTheme(snapshot.theme)
  }
  if (snapshot.language === 'en' || snapshot.language === 'zh-CN') {
    await changeAppLanguage(snapshot.language)
  }
  return true
}

function settingsUrl(systemUser: string, clientType: SettingsClientType): string {
  const query = new URLSearchParams({ systemUser, clientType })
  return `/api/user-settings?${query}`
}

function pendingSettingsKey(
  authUsername: string | undefined,
  systemUser: string,
  clientType: SettingsClientType
): string {
  return [
    'agentboard-cloud-settings-pending',
    encodeURIComponent(authUsername?.trim() || '__default__'),
    encodeURIComponent(systemUser),
    clientType,
  ].join(':')
}

function readPendingSettings(
  authUsername: string | undefined,
  systemUser: string,
  clientType: SettingsClientType
): CloudSettingsSnapshot | null {
  const value = safeStorage.getItem(pendingSettingsKey(authUsername, systemUser, clientType))
  if (typeof value !== 'string') return null
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as CloudSettingsSnapshot
      : null
  } catch {
    return null
  }
}

function writePendingSettings(
  authUsername: string | undefined,
  systemUser: string,
  clientType: SettingsClientType,
  snapshot: CloudSettingsSnapshot
): void {
  safeStorage.setItem(
    pendingSettingsKey(authUsername, systemUser, clientType),
    JSON.stringify(snapshot)
  )
}

function clearPendingSettings(
  authUsername: string | undefined,
  systemUser: string,
  clientType: SettingsClientType
): void {
  safeStorage.removeItem(pendingSettingsKey(authUsername, systemUser, clientType))
}

async function loadCloudSettings(
  systemUser: string,
  clientType: SettingsClientType,
  signal: AbortSignal
): Promise<UserSettingsResponse> {
  const response = await fetch(settingsUrl(systemUser, clientType), { signal })
  if (!response.ok) throw new Error(`Unable to load cloud settings (${response.status})`)
  return response.json() as Promise<UserSettingsResponse>
}

async function saveCloudSettings(
  systemUser: string,
  clientType: SettingsClientType,
  snapshot: CloudSettingsSnapshot,
  signal?: AbortSignal
): Promise<void> {
  const response = await fetch('/api/user-settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemUser,
      clientType,
      settings: snapshot,
    }),
    signal,
  })
  if (!response.ok) throw new Error(`Unable to save cloud settings (${response.status})`)
}

export async function saveCloudSettingsNow(
  systemUser: string,
  authUsername?: string,
  signal?: AbortSignal
): Promise<void> {
  const clientType = getSettingsClientType()
  const snapshot = createCloudSettingsSnapshot(systemUser)
  writePendingSettings(authUsername, systemUser, clientType, snapshot)
  await saveCloudSettings(systemUser, clientType, snapshot, signal)
  clearPendingSettings(authUsername, systemUser, clientType)
}

export function useCloudSettings(options: {
  authUsername?: string
  systemUser?: string
  enabled: boolean
}): CloudSettingsStatus {
  const { authUsername, systemUser, enabled } = options
  const [status, setStatus] = useState<CloudSettingsStatus>('loading')

  useEffect(() => {
    if (!enabled || !systemUser) {
      setStatus('loading')
      return
    }

    const clientType = getSettingsClientType()
    const controller = new AbortController()
    let disposed = false
    let saveTimer: ReturnType<typeof setTimeout> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let saveInFlight = false
    let saveAgain = false
    let unsubscribeSettings: (() => void) | null = null
    let unsubscribeTheme: (() => void) | null = null

    const runSave = async () => {
      if (disposed) return
      if (saveInFlight) {
        saveAgain = true
        return
      }
      saveInFlight = true
      setStatus('saving')
      try {
        await saveCloudSettingsNow(systemUser, authUsername, controller.signal)
        if (!disposed) setStatus('synced')
      } catch {
        if (!disposed) {
          setStatus('offline')
          retryTimer = setTimeout(() => void runSave(), 5000)
        }
      } finally {
        saveInFlight = false
        if (saveAgain && !disposed) {
          saveAgain = false
          void runSave()
        }
      }
    }

    const queueSave = () => {
      if (disposed) return
      const selectedSystemUser = useSettingsStore.getState().selectedSystemUser
      if (selectedSystemUser && selectedSystemUser !== systemUser) return
      writePendingSettings(
        authUsername,
        systemUser,
        clientType,
        createCloudSettingsSnapshot(systemUser)
      )
      if (saveTimer) clearTimeout(saveTimer)
      if (retryTimer) clearTimeout(retryTimer)
      saveTimer = setTimeout(() => void runSave(), 300)
    }

    const handleLanguageChanged = () => queueSave()

    const initialize = async () => {
      setStatus('loading')
      try {
        const pending = readPendingSettings(authUsername, systemUser, clientType)
        if (pending) {
          await applyCloudSettingsSnapshot(pending, systemUser)
          await saveCloudSettingsNow(systemUser, authUsername, controller.signal)
        } else {
          const response = await loadCloudSettings(systemUser, clientType, controller.signal)
          if (disposed) return
          if (response.settings === null) {
            await saveCloudSettingsNow(systemUser, authUsername, controller.signal)
          } else {
            await applyCloudSettingsSnapshot(response.settings, systemUser)
          }
        }
        if (!disposed) setStatus('synced')
      } catch {
        if (!disposed) {
          writePendingSettings(
            authUsername,
            systemUser,
            clientType,
            createCloudSettingsSnapshot(systemUser)
          )
          setStatus('offline')
          retryTimer = setTimeout(() => void runSave(), 5000)
        }
      }

      if (disposed) return
      unsubscribeSettings = useSettingsStore.subscribe(queueSave)
      unsubscribeTheme = useThemeStore.subscribe(queueSave)
      i18n.on('languageChanged', handleLanguageChanged)
    }

    void initialize()

    return () => {
      disposed = true
      controller.abort()
      if (saveTimer) clearTimeout(saveTimer)
      if (retryTimer) clearTimeout(retryTimer)
      unsubscribeSettings?.()
      unsubscribeTheme?.()
      i18n.off('languageChanged', handleLanguageChanged)
    }
  }, [authUsername, enabled, systemUser])

  return status
}
