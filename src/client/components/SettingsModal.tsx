import { useEffect, useRef, useState } from 'react'
import BackendAddressSettings from './BackendAddressSettings'
import {
  DEFAULT_PROJECT_DIR,
  DEFAULT_SYSTEM_USER_PROJECT_DIR,
  MAX_PRESETS,
  FONT_OPTIONS,
  resolveSystemUserPathPreferences,
  useSettingsStore,
  type CommandPreset,
  type FontOption,
  type SessionSortDirection,
  type SessionSortMode,
  type ShortcutModifier,
} from '../stores/settingsStore'
import { HISTORY_MAX_AGE_MIN_HOURS, HISTORY_MAX_AGE_MAX_HOURS } from '@shared/types'
import { getEffectiveModifier, getModifierDisplay } from '../utils/device'
import { Switch } from './Switch'
import { playPermissionSound, playIdleSound, primeAudio } from '../utils/sound'
import SoundOptions from './SoundOptions'
import { useAppTranslation } from '../i18n/useAppTranslation'
import LanguageSelect from './LanguageSelect'
import {
  getCompletionNotificationPermissionState,
  requestCompletionNotificationPermission,
  sendFallbackNotificationTest,
  sendWindowsNotificationTest,
  watchCompletionNotificationPermission,
  type CompletionNotificationPermissionState,
} from '../utils/completionNotification'
import {
  saveCloudSettingsNow,
  type CloudSettingsStatus,
} from '../hooks/useCloudSettings'

interface SettingsChangeFlags {
  webglChanged: boolean
}

const EMPTY_SYSTEM_USERS: string[] = []

interface SettingsModalProps {
  isOpen: boolean
  onClose: (flags?: SettingsChangeFlags) => void
  authUsername?: string
  cloudSettingsStatus?: CloudSettingsStatus
  systemUsers?: string[]
  systemUser?: string
  onSystemUserChange?: (username: string) => void
  slotName?: string
  onSwitchSlot?: () => void
}

export default function SettingsModal({
  isOpen,
  onClose,
  authUsername,
  cloudSettingsStatus = 'loading',
  systemUsers = EMPTY_SYSTEM_USERS,
  systemUser,
  onSystemUserChange,
  slotName,
  onSwitchSlot,
}: SettingsModalProps) {
  const { t, i18n } = useAppTranslation()
  const selectedSystemUser = useSettingsStore((state) => state.selectedSystemUser)
  const setSelectedSystemUser = useSettingsStore((state) => state.setSelectedSystemUser)
  const legacyDefaultProjectDir = useSettingsStore((state) => state.defaultProjectDir)
  const legacyLastProjectPath = useSettingsStore((state) => state.lastProjectPath)
  const legacyRecentPaths = useSettingsStore((state) => state.recentPaths)
  const systemUserPaths = useSettingsStore((state) => state.systemUserPaths)
  const setDefaultProjectDir = useSettingsStore(
    (state) => state.setDefaultProjectDir
  )
  const setSystemUserDefaultProjectDir = useSettingsStore(
    (state) => state.setSystemUserDefaultProjectDir
  )
  const defaultProjectDir = resolveSystemUserPathPreferences(
    systemUserPaths,
    selectedSystemUser ?? systemUser,
    {
      defaultProjectDir: legacyDefaultProjectDir,
      lastProjectPath: legacyLastProjectPath,
      recentPaths: legacyRecentPaths,
    }
  ).defaultProjectDir
  const commandPresets = useSettingsStore((state) => state.commandPresets)
  const setCommandPresets = useSettingsStore((state) => state.setCommandPresets)
  const defaultPresetId = useSettingsStore((state) => state.defaultPresetId)
  const setDefaultPresetId = useSettingsStore((state) => state.setDefaultPresetId)
  const sessionSortMode = useSettingsStore((state) => state.sessionSortMode)
  const setSessionSortMode = useSettingsStore(
    (state) => state.setSessionSortMode
  )
  const sessionSortDirection = useSettingsStore(
    (state) => state.sessionSortDirection
  )
  const setSessionSortDirection = useSettingsStore(
    (state) => state.setSessionSortDirection
  )
  const useWebGL = useSettingsStore((state) => state.useWebGL)
  const setUseWebGL = useSettingsStore((state) => state.setUseWebGL)
  const fontSize = useSettingsStore((state) => state.fontSize)
  const setFontSize = useSettingsStore((state) => state.setFontSize)
  const lineHeight = useSettingsStore((state) => state.lineHeight)
  const setLineHeight = useSettingsStore((state) => state.setLineHeight)
  const letterSpacing = useSettingsStore((state) => state.letterSpacing)
  const setLetterSpacing = useSettingsStore((state) => state.setLetterSpacing)
  const fontOption = useSettingsStore((state) => state.fontOption)
  const setFontOption = useSettingsStore((state) => state.setFontOption)
  const customFontFamily = useSettingsStore((state) => state.customFontFamily)
  const setCustomFontFamily = useSettingsStore((state) => state.setCustomFontFamily)
  const shortcutModifier = useSettingsStore((state) => state.shortcutModifier)
  const setShortcutModifier = useSettingsStore(
    (state) => state.setShortcutModifier
  )
  const showProjectName = useSettingsStore((state) => state.showProjectName)
  const setShowProjectName = useSettingsStore(
    (state) => state.setShowProjectName
  )
  const showLastUserMessage = useSettingsStore(
    (state) => state.showLastUserMessage
  )
  const setShowLastUserMessage = useSettingsStore(
    (state) => state.setShowLastUserMessage
  )
  const showSessionIdPrefix = useSettingsStore(
    (state) => state.showSessionIdPrefix
  )
  const setShowSessionIdPrefix = useSettingsStore(
    (state) => state.setShowSessionIdPrefix
  )
  const soundOnPermission = useSettingsStore((state) => state.soundOnPermission)
  const setSoundOnPermission = useSettingsStore((state) => state.setSoundOnPermission)
  const soundOnIdle = useSettingsStore((state) => state.soundOnIdle)
  const setSoundOnIdle = useSettingsStore((state) => state.setSoundOnIdle)
  const notifyOnCompletion = useSettingsStore((state) => state.notifyOnCompletion)
  const setNotifyOnCompletion = useSettingsStore((state) => state.setNotifyOnCompletion)

  const [draftDir, setDraftDir] = useState(defaultProjectDir)
  const [draftPresets, setDraftPresets] = useState<CommandPreset[]>(commandPresets)
  const [draftDefaultPresetId, setDraftDefaultPresetId] = useState(defaultPresetId)
  const [draftSortMode, setDraftSortMode] =
    useState<SessionSortMode>(sessionSortMode)
  const [draftSortDirection, setDraftSortDirection] =
    useState<SessionSortDirection>(sessionSortDirection)
  const [draftUseWebGL, setDraftUseWebGL] = useState(useWebGL)
  const [draftFontSize, setDraftFontSize] = useState(fontSize)
  const [draftLineHeight, setDraftLineHeight] = useState(lineHeight)
  const [draftLetterSpacing, setDraftLetterSpacing] = useState(letterSpacing)
  const [draftFontOption, setDraftFontOption] = useState<FontOption>(fontOption)
  const [draftCustomFontFamily, setDraftCustomFontFamily] = useState(customFontFamily)
  const [draftShortcutModifier, setDraftShortcutModifier] = useState<
    ShortcutModifier | 'auto'
  >(shortcutModifier)
  const [draftShowProjectName, setDraftShowProjectName] =
    useState(showProjectName)
  const [draftShowLastUserMessage, setDraftShowLastUserMessage] = useState(
    showLastUserMessage
  )
  const [draftShowSessionIdPrefix, setDraftShowSessionIdSuffix] = useState(
    showSessionIdPrefix
  )
  const [draftSoundOnPermission, setDraftSoundOnPermission] = useState(soundOnPermission)
  const [draftSoundOnIdle, setDraftSoundOnIdle] = useState(soundOnIdle)
  const [draftNotifyOnCompletion, setDraftNotifyOnCompletion] = useState(notifyOnCompletion)
  const [notificationTestStatus, setNotificationTestStatus] = useState<
    | 'idle'
    | 'sending'
    | 'windows-sent'
    | 'browser-sent'
    | 'delivery-failed'
    | 'unavailable'
  >('idle')
  const [notificationPermissionState, setNotificationPermissionState] =
    useState<CompletionNotificationPermissionState>(() =>
      getCompletionNotificationPermissionState()
    )
  const [draftSystemUser, setDraftSystemUser] = useState(
    selectedSystemUser ?? systemUser ?? ''
  )

  // Server-side settings (fetched from API)
  const [tmuxMouseMode, setTmuxMouseMode] = useState(true)
  const [tmuxMouseModeLoading, setTmuxMouseModeLoading] = useState(false)
  const [terminalColors, setTerminalColors] = useState(true)
  const [terminalColorsLoading, setTerminalColorsLoading] = useState(true)
  const [preferWindowName, setPreferWindowName] = useState(false)
  const [preferWindowNameLoading, setPreferWindowNameLoading] = useState(false)
  const [historyMaxAgeHours, setHistoryMaxAgeHours] = useState(24)
  const [historyMaxAgeHoursLoading, setHistoryMaxAgeHoursLoading] = useState(false)

  // New preset form state
  const [showAddForm, setShowAddForm] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [newCommand, setNewCommand] = useState('')
  const [newAgentType, setNewAgentType] = useState<'claude' | 'codex' | ''>('')
  const reenableTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const terminalColorsLoadIdRef = useRef(0)

  useEffect(() => {
    if (!isOpen) return
    return watchCompletionNotificationPermission(setNotificationPermissionState)
  }, [isOpen])

  useEffect(() => {
    const terminalColorsLoadId = ++terminalColorsLoadIdRef.current
    if (reenableTimeoutRef.current) {
      clearTimeout(reenableTimeoutRef.current)
      reenableTimeoutRef.current = null
    }

    if (isOpen) {
      setDraftSystemUser(selectedSystemUser ?? systemUser ?? systemUsers[0] ?? '')
      setDraftDir(defaultProjectDir)
      setDraftPresets(commandPresets)
      setDraftDefaultPresetId(defaultPresetId)
      setDraftSortMode(sessionSortMode)
      setDraftSortDirection(sessionSortDirection)
      setDraftUseWebGL(useWebGL)
      setDraftFontSize(fontSize)
      setDraftLineHeight(lineHeight)
      setDraftLetterSpacing(letterSpacing)
      setDraftFontOption(fontOption)
      setDraftCustomFontFamily(customFontFamily)
      setDraftShortcutModifier(shortcutModifier)
      setDraftShowProjectName(showProjectName)
      setDraftShowLastUserMessage(showLastUserMessage)
      setDraftShowSessionIdSuffix(showSessionIdPrefix)
      setDraftSoundOnPermission(soundOnPermission)
      setDraftSoundOnIdle(soundOnIdle)
      setDraftNotifyOnCompletion(notifyOnCompletion)
      setNotificationTestStatus('idle')
      setNotificationPermissionState(getCompletionNotificationPermissionState())
      setShowAddForm(false)
      setNewLabel('')
      setNewCommand('')
      setNewAgentType('')
      // Fetch server-side settings
      fetch('/api/settings/tmux-mouse-mode')
        .then((res) => res.json())
        .then((data: { enabled: boolean }) => setTmuxMouseMode(data.enabled))
        .catch(() => {})
      setTerminalColorsLoading(true)
      fetch('/api/settings/terminal-colors')
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          return res.json()
        })
        .then((data: { enabled: boolean }) => {
          if (terminalColorsLoadIdRef.current === terminalColorsLoadId) {
            setTerminalColors(data.enabled)
          }
        })
        .catch(() => {})
        .finally(() => {
          if (terminalColorsLoadIdRef.current === terminalColorsLoadId) {
            setTerminalColorsLoading(false)
          }
        })
      fetch('/api/settings/history-max-age-hours')
        .then((res) => res.json())
        .then((data: { hours: number }) => setHistoryMaxAgeHours(data.hours))
        .catch(() => {})
      fetch('/api/settings/prefer-window-name')
        .then((res) => res.json())
        .then((data: { enabled: boolean }) => setPreferWindowName(data.enabled))
        .catch(() => {})
      // Disable terminal textarea when modal opens to prevent keyboard capture
      if (typeof document !== 'undefined') {
        const textarea = document.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
        if (textarea && typeof textarea.setAttribute === 'function') {
          if (typeof textarea.blur === 'function') textarea.blur()
          textarea.setAttribute('disabled', 'true')
        }
      }
    } else {
      // Re-enable terminal textarea when modal closes
      if (typeof document !== 'undefined') {
        reenableTimeoutRef.current = setTimeout(() => {
          if (typeof document === 'undefined') {
            return
          }
          const textarea = document.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
          if (textarea) {
            textarea.removeAttribute('disabled')
            textarea.focus()
          }
        }, 300)
      }
    }
    return () => {
      if (reenableTimeoutRef.current) {
        clearTimeout(reenableTimeoutRef.current)
        reenableTimeoutRef.current = null
      }
    }
  }, [
    commandPresets,
    defaultPresetId,
    defaultProjectDir,
    sessionSortMode,
    sessionSortDirection,
    useWebGL,
    fontSize,
    lineHeight,
    letterSpacing,
    fontOption,
    customFontFamily,
    shortcutModifier,
    showProjectName,
    showLastUserMessage,
    showSessionIdPrefix,
    soundOnPermission,
    soundOnIdle,
    notifyOnCompletion,
    selectedSystemUser,
    systemUser,
    systemUsers,
    isOpen,
  ])

  // Handle Escape key to close modal
  useEffect(() => {
    if (!isOpen) return
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typeof e.stopPropagation === 'function') e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) {
    return null
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmedDir = draftDir.trim()
    const webglChanged = draftUseWebGL !== useWebGL
    const systemUserChanged = Boolean(
      draftSystemUser && draftSystemUser !== selectedSystemUser
    )
    if (draftSystemUser) {
      setSelectedSystemUser(draftSystemUser)
      setSystemUserDefaultProjectDir(
        draftSystemUser,
        trimmedDir || DEFAULT_SYSTEM_USER_PROJECT_DIR
      )
    } else {
      setDefaultProjectDir(trimmedDir || DEFAULT_PROJECT_DIR)
    }
    setCommandPresets(draftPresets)
    setDefaultPresetId(draftDefaultPresetId)
    setSessionSortMode(draftSortMode)
    setSessionSortDirection(draftSortDirection)
    setUseWebGL(draftUseWebGL)
    setFontSize(draftFontSize)
    setLineHeight(draftLineHeight)
    setLetterSpacing(draftLetterSpacing)
    setFontOption(draftFontOption)
    setCustomFontFamily(draftCustomFontFamily)
    setShortcutModifier(draftShortcutModifier)
    setShowProjectName(draftShowProjectName)
    setShowLastUserMessage(draftShowLastUserMessage)
    setShowSessionIdPrefix(draftShowSessionIdPrefix)
    setSoundOnPermission(draftSoundOnPermission)
    setSoundOnIdle(draftSoundOnIdle)
    setNotifyOnCompletion(draftNotifyOnCompletion)
    if (systemUserChanged) {
      try {
        await saveCloudSettingsNow(draftSystemUser, authUsername)
      } catch {
        // The scoped pending snapshot remains in local storage and is retried
        // before the target profile reads an older cloud copy after reload.
      }
    }
    onClose({ webglChanged })
    if (systemUserChanged) onSystemUserChange?.(draftSystemUser)
  }

  const handleUpdatePreset = (presetId: string, updates: Partial<CommandPreset>) => {
    setDraftPresets(presets =>
      presets.map(p => p.id === presetId ? { ...p, ...updates } : p)
    )
  }

  const handleDeletePreset = (presetId: string) => {
    const preset = draftPresets.find(p => p.id === presetId)
    if (!preset || preset.isBuiltIn) return

    const filtered = draftPresets.filter(p => p.id !== presetId)
    setDraftPresets(filtered)

    // Update default if deleted preset was default
    if (presetId === draftDefaultPresetId) {
      setDraftDefaultPresetId(
        filtered.find((candidate) => candidate.id === 'claude')?.id ||
        filtered[0]?.id ||
        'claude'
      )
    }
  }

  const handleAddPreset = () => {
    if (!newLabel.trim() || !newCommand.trim()) return
    if (draftPresets.length >= MAX_PRESETS) return

    const newPreset: CommandPreset = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: newLabel.trim(),
      command: newCommand.trim(),
      isBuiltIn: false,
      agentType: newAgentType || undefined,
    }

    setDraftPresets([...draftPresets, newPreset])
    setShowAddForm(false)
    setNewLabel('')
    setNewCommand('')
    setNewAgentType('')
  }

  const canAddPreset = draftPresets.length < MAX_PRESETS

  const handleTmuxMouseModeChange = (enabled: boolean) => {
    setTmuxMouseModeLoading(true)
    setTmuxMouseMode(enabled)
    fetch('/api/settings/tmux-mouse-mode', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
      // The server rolls the setting back when persistence fails (500), so a
      // non-ok response must revert the optimistic UI value too.
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
      })
      .catch(() => setTmuxMouseMode(!enabled)) // Revert on error
      .finally(() => setTmuxMouseModeLoading(false))
  }

  const handlePreferWindowNameChange = (enabled: boolean) => {
    setPreferWindowNameLoading(true)
    setPreferWindowName(enabled)
    fetch('/api/settings/prefer-window-name', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
      })
      .catch(() => setPreferWindowName(!enabled)) // Revert on error
      .finally(() => setPreferWindowNameLoading(false))
  }

  const handleTerminalColorsChange = (enabled: boolean) => {
    setTerminalColorsLoading(true)
    setTerminalColors(enabled)
    fetch('/api/settings/terminal-colors', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
      })
      .catch(() => setTerminalColors(!enabled))
      .finally(() => setTerminalColorsLoading(false))
  }

  const handleHistoryMaxAgeHoursChange = (hours: number) => {
    const prevHours = historyMaxAgeHours
    setHistoryMaxAgeHoursLoading(true)
    setHistoryMaxAgeHours(hours)
    fetch('/api/settings/history-max-age-hours', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hours }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
      })
      .catch(() => setHistoryMaxAgeHours(prevHours)) // Revert on error
      .finally(() => setHistoryMaxAgeHoursLoading(false))
  }

  const requestBrowserNotificationPermission = () => {
    // Invoke requestPermission synchronously from the button/switch gesture.
    // Deferring this behind a fetch or a generic page click lets browsers
    // suppress the prompt as unsolicited.
    const permissionRequest = requestCompletionNotificationPermission()
    void permissionRequest.then(() => {
      setNotificationPermissionState(getCompletionNotificationPermissionState())
    })
    return permissionRequest
  }

  const retryBrowserNotificationPermission = () => {
    // Re-read after a site-settings change and still issue requestPermission
    // from this direct click so Edge refreshes its renderer-side state.
    const permissionState = getCompletionNotificationPermissionState()
    setNotificationPermissionState(permissionState)
    if (permissionState === 'default' || permissionState === 'denied') {
      return requestBrowserNotificationPermission()
    }
    return Promise.resolve(permissionState === 'granted' || permissionState === 'native')
  }

  const handleNotificationTest = () => {
    setNotificationTestStatus('sending')
    // Permission requests must start directly from this click. Once granted,
    // let the frontend deliver to Windows through the browser first.
    const permissionRequest = requestBrowserNotificationPermission()
    void permissionRequest.then(async (permitted) => {
      if (permitted) {
        const browserSent = await sendFallbackNotificationTest(
          t('settings.notificationTestTitle'),
          t('settings.notificationTestBody')
        )
        if (browserSent) {
          setNotificationTestStatus('browser-sent')
          return
        }
      }

      const windowsResult = await sendWindowsNotificationTest(i18n.language)
      if (windowsResult.delivered) {
        setNotificationTestStatus('windows-sent')
        return
      }
      setNotificationTestStatus(permitted ? 'delivery-failed' : 'unavailable')
    })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-0 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="flex h-[100dvh] w-full max-w-lg flex-col overflow-hidden border-0 bg-elevated sm:h-auto sm:max-h-[90vh] sm:border"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        data-testid="settings-modal"
      >
        <div className="flex items-center justify-between gap-4 px-4 pb-0 pt-[max(1rem,env(safe-area-inset-top))] sm:p-6 sm:pb-0">
          <h2 id="settings-modal-title" className="text-sm font-semibold uppercase tracking-wider text-primary text-balance">
            {t('settings.title')}
          </h2>
          <span
            className={`text-[10px] ${cloudSettingsStatus === 'offline' ? 'text-danger' : 'text-muted'}`}
            role="status"
          >
            {cloudSettingsStatus === 'synced'
              ? t('settings.cloudSynced')
              : cloudSettingsStatus === 'offline'
                ? t('settings.cloudOffline')
                : t('settings.cloudSyncing')}
          </span>
        </div>

        <div className="mobile-scroll-y min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6">

        <div className="mt-5 space-y-4">
          <div className="border-b border-border pb-4">
            <LanguageSelect id="settings-language" />
          </div>
          <div className="border-b border-border pb-4">
            <BackendAddressSettings enabled={isOpen} />
          </div>
          {systemUsers.length > 0 && (
            <div className="border-b border-border pb-4">
              <label className="mb-1.5 block text-xs text-secondary">
                {t('settings.serverUser')}
              </label>
              <select
                value={draftSystemUser}
                onChange={(event) => {
                  const nextSystemUser = event.target.value
                  setDraftSystemUser(nextSystemUser)
                  setDraftDir(resolveSystemUserPathPreferences(
                    systemUserPaths,
                    nextSystemUser
                  ).defaultProjectDir)
                }}
                className="input h-[40px]"
                aria-label={t('auth.serverUser')}
              >
                {systemUsers.map((username) => (
                  <option key={username} value={username}>{username}</option>
                ))}
              </select>
              <p className="mt-1.5 text-[10px] leading-4 text-muted">
                {t('settings.serverUserHelp')}
              </p>
            </div>
          )}
          {slotName && onSwitchSlot && (
            <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
              <div className="min-w-0">
                <span className="block text-xs text-secondary">{t('settings.workspaceSlot')}</span>
                <span className="block truncate text-sm text-primary">{slotName}</span>
              </div>
              <button type="button" className="btn h-8 shrink-0 px-3 text-xs" onClick={onSwitchSlot}>
                {t('settings.switchSlot')}
              </button>
            </div>
          )}
          <div>
            <label className="mb-1.5 block text-xs text-secondary">
              {t('settings.defaultProjectDir')}
            </label>
            <input
              value={draftDir}
              onChange={(event) => setDraftDir(event.target.value)}
              placeholder={
                draftSystemUser
                  ? DEFAULT_SYSTEM_USER_PROJECT_DIR
                  : DEFAULT_PROJECT_DIR
              }
              className="input"
              autoFocus
            />
          </div>

          {/* Command Presets Section */}
          <div className="border-t border-border pt-4">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs text-secondary">
                {t('settings.commandPresets')}
              </label>
              <select
                value={draftDefaultPresetId}
                onChange={(e) => setDraftDefaultPresetId(e.target.value)}
                className="input text-xs py-1 px-2 w-auto"
              >
                {draftPresets.map(p => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>
            <p className="text-[10px] text-muted mb-3">
              {t('settings.commandPresetsHelp')}
            </p>

            <div className="space-y-3">
              {draftPresets.map(preset => (
                <div
                  key={preset.id}
                  className="border border-border p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <input
                        value={preset.label}
                        onChange={(e) => handleUpdatePreset(preset.id, { label: e.target.value })}
                        className="input text-sm py-1 px-2 w-32"
                        placeholder={t('settings.label')}
                      />
                    </div>
                    {!preset.isBuiltIn && (
                      <button
                        type="button"
                        onClick={() => handleDeletePreset(preset.id)}
                        className="btn text-xs px-2 py-1 text-error hover:bg-error/10"
                      >
                        {t('settings.delete')}
                      </button>
                    )}
                  </div>

                  <div>
                    <label className="text-[10px] text-muted block mb-1">{t('settings.command')}</label>
                    <input
                      value={preset.command}
                      onChange={(e) => handleUpdatePreset(preset.id, { command: e.target.value })}
                      className="input text-xs py-1 px-2 font-mono w-full"
                      placeholder="command --flags"
                    />
                  </div>

                  {!preset.isBuiltIn && (
                    <div>
                      <label className="text-[10px] text-muted block mb-1">{t('settings.icon')}</label>
                      <select
                        value={preset.agentType || ''}
                        onChange={(e) => handleUpdatePreset(preset.id, {
                          agentType: e.target.value as 'claude' | 'codex' | undefined || undefined
                        })}
                        className="input text-xs py-1 px-2 w-auto"
                      >
                        <option value="">{t('settings.terminal')}</option>
                        <option value="claude">Claude</option>
                        <option value="codex">Codex</option>
                      </select>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Add Preset Form */}
            {showAddForm ? (
              <div className="mt-3 border border-border p-3 space-y-2">
                <div className="text-xs text-secondary mb-2">{t('settings.newPreset')}</div>
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  className="input text-xs py-1 px-2 w-full"
                  placeholder={t('settings.label')}
                />
                <input
                  value={newCommand}
                  onChange={(e) => setNewCommand(e.target.value)}
                  className="input text-xs py-1 px-2 font-mono w-full"
                  placeholder="command --flags"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={newAgentType}
                    onChange={(e) => setNewAgentType(e.target.value as 'claude' | 'codex' | '')}
                    className="input text-xs py-1 px-2 w-auto"
                  >
                    <option value="">{t('settings.terminalIcon')}</option>
                    <option value="claude">{t('settings.claudeIcon')}</option>
                    <option value="codex">{t('settings.codexIcon')}</option>
                  </select>
                  <div className="flex-1" />
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="btn text-xs px-2 py-1"
                  >
                    {t('settings.cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={handleAddPreset}
                    disabled={!newLabel.trim() || !newCommand.trim()}
                    className="btn btn-primary text-xs px-2 py-1"
                  >
                    {t('settings.add')}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                disabled={!canAddPreset}
                className="btn text-xs mt-3 w-full"
              >
                {canAddPreset
                  ? t('settings.addPreset')
                  : t('settings.maxPresets', { count: MAX_PRESETS })}
              </button>
            )}
          </div>

          <div className="border-t border-border pt-4">
            <label className="mb-2 block text-xs text-secondary">
              {t('settings.sessionListOrder')}
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                className={`btn flex-1 ${draftSortMode === 'created' ? 'btn-primary' : ''}`}
                onClick={() => setDraftSortMode('created')}
              >
                {t('settings.created')}
              </button>
              <button
                type="button"
                className={`btn flex-1 ${draftSortMode === 'status' ? 'btn-primary' : ''}`}
                onClick={() => setDraftSortMode('status')}
              >
                {t('settings.status')}
              </button>
              <button
                type="button"
                className={`btn flex-1 ${draftSortMode === 'manual' ? 'btn-primary' : ''}`}
                onClick={() => setDraftSortMode('manual')}
              >
                {t('settings.manual')}
              </button>
            </div>
            {draftSortMode !== 'created' && (
              <p className="mt-1.5 text-[10px] text-muted">
                {draftSortMode === 'status'
                  ? t('settings.statusOrderHelp')
                  : t('settings.manualOrderHelp')}
              </p>
            )}
          </div>

          {draftSortMode === 'created' && (
            <div>
              <label className="mb-2 block text-xs text-secondary">
                {t('settings.sortDirection')}
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={`btn flex-1 ${draftSortDirection === 'desc' ? 'btn-primary' : ''}`}
                  onClick={() => setDraftSortDirection('desc')}
                >
                  {t('settings.newestFirst')}
                </button>
                <button
                  type="button"
                  className={`btn flex-1 ${draftSortDirection === 'asc' ? 'btn-primary' : ''}`}
                  onClick={() => setDraftSortDirection('asc')}
                >
                  {t('settings.oldestFirst')}
                </button>
              </div>
            </div>
          )}

          <div className="border-t border-border pt-4 space-y-3">
            <label className="mb-1 block text-xs text-secondary">
              {t('settings.sessionListDetails')}
            </label>
            <div className="flex items-center justify-between">
              <div className="text-sm text-primary">{t('settings.projectName')}</div>
              <Switch
                checked={draftShowProjectName}
                onCheckedChange={setDraftShowProjectName}
              />
            </div>
            <div className="flex items-center justify-between">
              <div className="text-sm text-primary">{t('settings.lastUserMessage')}</div>
              <Switch
                checked={draftShowLastUserMessage}
                onCheckedChange={setDraftShowLastUserMessage}
              />
            </div>
            <div className="flex items-center justify-between">
              <div className="text-sm text-primary">{t('settings.sessionIdPrefix')}</div>
              <Switch
                checked={draftShowSessionIdPrefix}
                onCheckedChange={setDraftShowSessionIdSuffix}
              />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.historyLookback')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.historyLookbackHelp', {
                    min: HISTORY_MAX_AGE_MIN_HOURS,
                    max: HISTORY_MAX_AGE_MAX_HOURS,
                  })}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={HISTORY_MAX_AGE_MIN_HOURS}
                  max={HISTORY_MAX_AGE_MAX_HOURS}
                  value={historyMaxAgeHours}
                  onChange={(e) => {
                    const val = parseInt(e.target.value, 10)
                    if (val >= HISTORY_MAX_AGE_MIN_HOURS && val <= HISTORY_MAX_AGE_MAX_HOURS) {
                      handleHistoryMaxAgeHoursChange(val)
                    }
                  }}
                  disabled={historyMaxAgeHoursLoading}
                  className="input text-xs py-1 px-2 w-16 text-center"
                />
                <span className="text-xs text-muted">{t('settings.hours')}</span>
              </div>
            </div>
          </div>

          <div className="border-t border-border pt-4 space-y-3">
            <label className="mb-1 block text-xs text-secondary">
              {t('settings.notifications')}
            </label>
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="text-sm text-primary">{t('settings.completionNotification')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.completionNotificationHelp')}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={notificationTestStatus === 'sending'}
                  onClick={handleNotificationTest}
                  className="btn text-xs px-2 py-1"
                >
                  {notificationTestStatus === 'sending'
                    ? t('settings.notificationTestSending')
                    : t('settings.test')}
                </button>
                <Switch
                  checked={draftNotifyOnCompletion}
                  onCheckedChange={(checked) => {
                    setDraftNotifyOnCompletion(checked)
                    if (checked) requestBrowserNotificationPermission()
                  }}
                />
              </div>
            </div>
            {notificationPermissionState === 'default' && (
              <button
                type="button"
                className="btn w-full px-3 py-2 text-xs"
                onClick={requestBrowserNotificationPermission}
              >
                {t('settings.allowBrowserNotifications')}
              </button>
            )}
            {notificationPermissionState !== 'default' && notificationPermissionState !== 'native' && (
              <p
                role="status"
                className={`text-[10px] ${
                  notificationPermissionState === 'granted'
                    ? 'text-working'
                    : 'text-approval'
                }`}
              >
                {t(`settings.browserNotificationPermission${
                  notificationPermissionState === 'granted'
                    ? 'Granted'
                    : notificationPermissionState === 'denied'
                      ? 'Denied'
                      : notificationPermissionState === 'insecure'
                        ? 'Insecure'
                        : 'Unsupported'
                }`)}
              </p>
            )}
            {notificationPermissionState === 'denied' && (
              <button
                type="button"
                className="btn w-full px-3 py-2 text-xs"
                onClick={retryBrowserNotificationPermission}
              >
                {t('settings.retryBrowserNotifications')}
              </button>
            )}
            {notificationTestStatus !== 'idle' && notificationTestStatus !== 'sending' && (
              <p
                role="status"
                className={`text-[10px] ${
                  notificationTestStatus === 'windows-sent'
                    || notificationTestStatus === 'browser-sent'
                    ? 'text-working'
                    : 'text-approval'
                }`}
              >
                {t(notificationTestStatus === 'windows-sent'
                  ? 'settings.notificationTestSent'
                  : notificationTestStatus === 'browser-sent'
                    ? 'settings.notificationTestBrowserSent'
                    : notificationTestStatus === 'delivery-failed'
                      ? 'settings.notificationTestDeliveryFailed'
                      : 'settings.notificationTestUnavailable')}
              </p>
            )}
            <div className="flex items-center justify-between">
              <div className="flex-1 text-sm text-primary">{t('settings.permissionSound')}</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void playPermissionSound()}
                  className="btn text-xs px-2 py-1"
                >
                  {t('settings.test')}
                </button>
                <Switch
                  checked={draftSoundOnPermission}
                  onCheckedChange={(checked) => {
                    setDraftSoundOnPermission(checked)
                    if (checked) void primeAudio() // Unlock audio on user gesture
                  }}
                />
              </div>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex-1 text-sm text-primary">{t('settings.idleSound')}</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void playIdleSound()}
                  className="btn text-xs px-2 py-1"
                >
                  {t('settings.test')}
                </button>
                <Switch
                  checked={draftSoundOnIdle}
                  onCheckedChange={(checked) => {
                    setDraftSoundOnIdle(checked)
                    if (checked) void primeAudio() // Unlock audio on user gesture
                  }}
                />
              </div>
            </div>
            <SoundOptions />
          </div>

          <div className="border-t border-border pt-4">
            <label className="mb-2 block text-xs text-secondary">
              {t('settings.terminalRendering')}
            </label>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.webgl')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.webglHelp')}
                </div>
              </div>
              <Switch
                checked={draftUseWebGL}
                onCheckedChange={setDraftUseWebGL}
              />
            </div>
            {draftUseWebGL !== useWebGL && (
              <p className="mt-2 text-[10px] text-approval">
                {t('settings.terminalReload')}
              </p>
            )}

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.mouseMode')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.mouseModeHelp')}
                </div>
              </div>
              <Switch
                checked={tmuxMouseMode}
                onCheckedChange={handleTmuxMouseModeChange}
                disabled={tmuxMouseModeLoading}
              />
            </div>

            <div className="mt-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm text-primary">{t('settings.terminalColors')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.terminalColorsHelp')}
                </div>
              </div>
              <Switch
                checked={terminalColors}
                onCheckedChange={handleTerminalColorsChange}
                disabled={terminalColorsLoading}
                ariaLabel={t('settings.enableTerminalColors')}
              />
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.preferWindowNames')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.preferWindowNamesHelp')}
                </div>
              </div>
              <Switch
                checked={preferWindowName}
                onCheckedChange={handlePreferWindowNameChange}
                disabled={preferWindowNameLoading}
              />
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.fontSize')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.fontSizeHelp')}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDraftFontSize(Math.max(6, draftFontSize - 1))}
                  className="flex h-7 w-7 items-center justify-center rounded bg-surface border border-border text-secondary hover:bg-hover"
                >
                  <span className="text-sm font-bold">−</span>
                </button>
                <span className="text-sm text-secondary w-6 text-center">{draftFontSize}</span>
                <button
                  type="button"
                  onClick={() => setDraftFontSize(Math.min(24, draftFontSize + 1))}
                  className="flex h-7 w-7 items-center justify-center rounded bg-surface border border-border text-secondary hover:bg-hover"
                >
                  <span className="text-sm font-bold">+</span>
                </button>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.lineHeight')}</div>
                <div className="text-[10px] text-muted">
                  {t('settings.lineHeightHelp')}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="1.0"
                  max="2.0"
                  step="0.1"
                  value={draftLineHeight}
                  onChange={(e) => setDraftLineHeight(parseFloat(e.target.value))}
                  className="w-20 h-1 bg-border rounded-lg appearance-none cursor-pointer accent-accent"
                />
                <span className="text-xs text-secondary w-8 text-right">{draftLineHeight.toFixed(1)}</span>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-sm text-primary">{t('settings.letterSpacing')}</div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="-3"
                  max="3"
                  step="1"
                  value={draftLetterSpacing}
                  onChange={(e) => setDraftLetterSpacing(parseInt(e.target.value, 10))}
                  className="w-20 h-1 bg-border rounded-lg appearance-none cursor-pointer accent-accent"
                />
                <span className="text-xs text-secondary w-8 text-right">{draftLetterSpacing}px</span>
              </div>
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm text-primary">{t('settings.fontFamily')}</div>
                </div>
                <select
                  value={draftFontOption}
                  onChange={(e) => setDraftFontOption(e.target.value as FontOption)}
                  className="input text-xs py-1 px-2 w-auto"
                >
                  {FONT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              {draftFontOption === 'custom' && (
                <input
                  value={draftCustomFontFamily}
                  onChange={(e) => setDraftCustomFontFamily(e.target.value)}
                  placeholder='"Fira Code", monospace'
                  className="input text-xs mt-2 font-mono"
                />
              )}
            </div>

          </div>

          <div className="border-t border-border pt-4">
            <label className="mb-2 block text-xs text-secondary">
              {t('settings.shortcutModifier')}
            </label>
            <div className="grid grid-cols-5 gap-1">
              {(
                ['auto', 'ctrl-option', 'ctrl-shift', 'cmd-option', 'cmd-shift'] as const
              ).map((mod) => (
                <button
                  key={mod}
                  type="button"
                  className={`btn text-xs px-2 ${draftShortcutModifier === mod ? 'btn-primary' : ''}`}
                  onClick={() => setDraftShortcutModifier(mod)}
                >
                  {mod === 'auto'
                    ? t('settings.auto')
                    : getModifierDisplay(mod)}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[10px] text-muted">
              {draftShortcutModifier === 'auto'
                ? t('settings.shortcuts', { modifier: getModifierDisplay(getEffectiveModifier('auto')) })
                : t('settings.shortcuts', { modifier: getModifierDisplay(draftShortcutModifier) })}
            </p>
          </div>
        </div>

        </div>

        <div className="flex justify-end gap-2 border-t border-border bg-elevated px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 sm:p-6 sm:pt-4">
          <button type="button" onClick={() => onClose()} className="btn">
            {t('settings.cancel')}
          </button>
          <button type="submit" className="btn btn-primary">
            {t('settings.save')}
          </button>
        </div>
      </form>
    </div>
  )
}
