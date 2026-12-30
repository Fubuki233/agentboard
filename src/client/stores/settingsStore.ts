import { useState, useEffect } from 'react'
import { DEFAULT_SOUND_CHOICES, type SoundRole } from '../utils/soundCatalog'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { safeStorage } from '../utils/storage'

const DEFAULT_PROJECT_DIR = '~/Documents/GitHub'
const DEFAULT_SYSTEM_USER_PROJECT_DIR = '~'
const DEFAULT_SYSTEM_USER_KEY = '__default__'
const DEFAULT_COMMAND = 'claude'
const MAX_PRESETS = 50
export const TERMINAL_PRESET_COMMAND = 'exec "${SHELL:-/bin/sh}" -i'
const LEGACY_TERMINAL_PRESET_COMMANDS = new Set([
  'bash -l',
  'exec "${SHELL:-/bin/sh}"',
])

// WebGL renderer produces blurry text on Safari Retina (texture atlas DPR bug)
const isSafariDesktop = typeof navigator !== 'undefined'
  && /^((?!chrome|android).)*safari/i.test(navigator.userAgent)
  && !/iPhone|iPad|iPod/.test(navigator.userAgent)
const DEFAULT_WEBGL = !(isSafariDesktop && (typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1) > 1)

// Terminal font configuration
export type FontOption = 'jetbrains-mono' | 'system' | 'custom'

export const FONT_OPTIONS: { id: FontOption; label: string; family: string }[] = [
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    family: '"JetBrains Mono Variable", "JetBrains Mono", "SF Mono", "Fira Code", ui-monospace, monospace',
  },
  {
    id: 'system',
    label: 'System Default',
    family: 'ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Code", "Consolas", monospace',
  },
  {
    id: 'custom',
    label: 'Custom',
    family: '', // Uses customFontFamily setting
  },
]

export function getFontFamily(fontOption: FontOption, customFontFamily: string): string {
  if (fontOption === 'custom' && customFontFamily.trim()) {
    return customFontFamily.trim()
  }
  const option = FONT_OPTIONS.find((o) => o.id === fontOption)
  return option?.family || FONT_OPTIONS[0].family
}

export type SessionSortMode = 'status' | 'created' | 'manual'
export type SessionSortDirection = 'asc' | 'desc'
export type ShortcutModifier = 'ctrl-option' | 'ctrl-shift' | 'cmd-option' | 'cmd-shift'

export interface SystemUserPathPreferences {
  defaultProjectDir: string
  lastProjectPath: string | null
  recentPaths: string[]
}

export function getSystemUserPathKey(systemUser: string | null | undefined): string {
  return systemUser?.trim() || DEFAULT_SYSTEM_USER_KEY
}

export function isSystemUserPathPreferenceAllowed(
  systemUser: string | null | undefined,
  value: string
): boolean {
  const username = systemUser?.trim()
  const candidate = value.trim()
  if (!username || !candidate || candidate === '~' || candidate.startsWith('~/')) {
    return true
  }
  if (candidate === '/home') return false
  if (!candidate.startsWith('/home/')) return true
  const expectedHome = `/home/${username}`
  return candidate === expectedHome || candidate.startsWith(`${expectedHome}/`)
}

function sanitizeSystemUserPathPreferences(
  systemUser: string,
  preferences: SystemUserPathPreferences
): SystemUserPathPreferences {
  const defaultProjectDir = typeof preferences?.defaultProjectDir === 'string' &&
    preferences.defaultProjectDir.trim() &&
    isSystemUserPathPreferenceAllowed(systemUser, preferences.defaultProjectDir)
    ? preferences.defaultProjectDir
    : DEFAULT_SYSTEM_USER_PROJECT_DIR
  const lastProjectPath = typeof preferences?.lastProjectPath === 'string' &&
    preferences.lastProjectPath.trim() &&
    isSystemUserPathPreferenceAllowed(systemUser, preferences.lastProjectPath)
    ? preferences.lastProjectPath
    : null
  const recentPaths = Array.isArray(preferences?.recentPaths)
    ? preferences.recentPaths.filter((entry): entry is string =>
      typeof entry === 'string' &&
      entry.trim().length > 0 &&
      isSystemUserPathPreferenceAllowed(systemUser, entry)
    ).slice(0, 5)
    : []
  return { defaultProjectDir, lastProjectPath, recentPaths }
}

export function resolveSystemUserPathPreferences(
  preferencesBySystemUser: Record<string, SystemUserPathPreferences>,
  systemUser: string | null | undefined,
  legacy?: Partial<SystemUserPathPreferences>
): SystemUserPathPreferences {
  const key = getSystemUserPathKey(systemUser)
  const rawStored = preferencesBySystemUser[key]
  const stored = systemUser?.trim() && rawStored
    ? sanitizeSystemUserPathPreferences(systemUser.trim(), rawStored)
    : rawStored
  const fallbackDefault = systemUser?.trim()
    ? DEFAULT_SYSTEM_USER_PROJECT_DIR
    : legacy?.defaultProjectDir || DEFAULT_PROJECT_DIR
  return {
    defaultProjectDir:
      typeof stored?.defaultProjectDir === 'string' && stored.defaultProjectDir.trim()
        ? stored.defaultProjectDir
        : fallbackDefault,
    lastProjectPath:
      typeof stored?.lastProjectPath === 'string' && stored.lastProjectPath.trim()
        ? stored.lastProjectPath
        : !systemUser?.trim() && typeof legacy?.lastProjectPath === 'string' && legacy.lastProjectPath.trim()
          ? legacy.lastProjectPath
          : null,
    recentPaths: Array.isArray(stored?.recentPaths)
      ? stored.recentPaths.filter((path): path is string => typeof path === 'string').slice(0, 5)
      : !systemUser?.trim() && Array.isArray(legacy?.recentPaths)
        ? legacy.recentPaths.filter((path): path is string => typeof path === 'string').slice(0, 5)
        : [],
  }
}

// Command preset system
export interface CommandPreset {
  id: string
  label: string
  command: string
  isBuiltIn: boolean
  agentType?: 'claude' | 'codex' | 'pi' | 'agy' | 'dsh'
}

export const DEFAULT_PRESETS: CommandPreset[] = [
  { id: 'terminal', label: 'Terminal', command: TERMINAL_PRESET_COMMAND, isBuiltIn: true },
  { id: 'claude', label: 'Claude', command: 'claude', isBuiltIn: true, agentType: 'claude' },
  { id: 'codex', label: 'Codex', command: 'codex', isBuiltIn: true, agentType: 'codex' },
  { id: 'agy', label: 'Agy', command: 'agy', isBuiltIn: true, agentType: 'agy' },
]

// Validation and helper functions
export function isValidPreset(p: unknown): p is CommandPreset {
  if (typeof p !== 'object' || p === null) return false
  const obj = p as Record<string, unknown>
  return (
    typeof obj.id === 'string' && obj.id.length >= 1 && obj.id.length <= 128 &&
    typeof obj.label === 'string' && obj.label.trim().length >= 1 && obj.label.length <= 64 &&
    typeof obj.command === 'string' && obj.command.trim().length >= 1 && obj.command.length <= 1024 &&
    typeof obj.isBuiltIn === 'boolean' &&
    (obj.agentType === undefined || obj.agentType === 'claude' || obj.agentType === 'codex' || obj.agentType === 'pi' || obj.agentType === 'agy' || obj.agentType === 'dsh')
  )
}

export function normalizePreset(p: CommandPreset): CommandPreset {
  return {
    ...p,
    label: p.label.trim().slice(0, 64),
    command: p.command.trim().slice(0, 1024),
  }
}

export function reconcileCommandPresets(presets: CommandPreset[]): CommandPreset[] {
  const defaultPresetById = new Map(DEFAULT_PRESETS.map((preset) => [preset.id, preset]))
  const agyDefault = defaultPresetById.get('agy')
  const validPresets = presets.filter(isValidPreset)
  const hasAgy = validPresets.some((preset) => preset.id === 'agy')
  const reconciled = validPresets.flatMap((preset) => {
    // Replace legacy built-in Pi preset in-place with Agy
    if (preset.id === 'pi' && preset.isBuiltIn) {
      return !hasAgy && agyDefault ? [normalizePreset(agyDefault)] : []
    }
    const defaultPreset = defaultPresetById.get(preset.id)
    if (!defaultPreset) return [normalizePreset(preset)]

    const command = preset.id === 'terminal' && LEGACY_TERMINAL_PRESET_COMMANDS.has(preset.command.trim())
      ? TERMINAL_PRESET_COMMAND
      : preset.command
    return [normalizePreset({
      ...preset,
      command,
      isBuiltIn: true,
      agentType: defaultPreset.agentType,
    })]
  })
  const existingIds = new Set(reconciled.map((preset) => preset.id))
  const withMissingBuiltIns = [
    ...reconciled,
    ...DEFAULT_PRESETS.filter((preset) => !existingIds.has(preset.id)),
  ]
  if (withMissingBuiltIns.length <= MAX_PRESETS) return withMissingBuiltIns

  const builtInIds = new Set(DEFAULT_PRESETS.map((preset) => preset.id))
  let customSlots = Math.max(0, MAX_PRESETS - builtInIds.size)
  return withMissingBuiltIns.filter((preset) => {
    if (builtInIds.has(preset.id)) return true
    if (customSlots === 0) return false
    customSlots -= 1
    return true
  })
}

export function getFullCommand(preset: CommandPreset): string {
  return preset.command.trim()
}

export function generatePresetId(existing: Set<string>): string {
  const maxAttempts = 100
  for (let i = 0; i < maxAttempts; i++) {
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    if (!existing.has(id)) return id
  }
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function resolveDefaultPresetId(
  presets: CommandPreset[],
  currentId: string
): string {
  if (presets.some(p => p.id === currentId)) return currentId
  return presets.find((preset) => preset.id === 'claude')?.id || presets[0]?.id || 'claude'
}

// Width constraints of the sidebar panel beside the activity bar
const SIDE_PANEL_MIN_WIDTH = 220
const SIDE_PANEL_MAX_WIDTH = 400
const SIDE_PANEL_DEFAULT_WIDTH = 288
/** What `sidebarWidth` was before v16 unless the user had changed it. */
const OLD_SIDEBAR_DEFAULT_WIDTH = 240

interface SettingsState {
  selectedSystemUser: string | null
  setSelectedSystemUser: (username: string | null) => void
  defaultProjectDir: string
  setDefaultProjectDir: (dir: string) => void
  defaultCommand: string
  setDefaultCommand: (cmd: string) => void
  lastProjectPath: string | null
  setLastProjectPath: (path: string) => void
  recentPaths: string[]
  addRecentPath: (path: string) => void
  systemUserPaths: Record<string, SystemUserPathPreferences>
  setSystemUserDefaultProjectDir: (
    systemUser: string | null | undefined,
    dir: string
  ) => void
  setSystemUserLastProjectPath: (
    systemUser: string | null | undefined,
    path: string
  ) => void
  addSystemUserRecentPath: (
    systemUser: string | null | undefined,
    path: string
  ) => void
  sessionSortMode: SessionSortMode
  setSessionSortMode: (mode: SessionSortMode) => void
  sessionSortDirection: SessionSortDirection
  setSessionSortDirection: (direction: SessionSortDirection) => void
  manualSessionOrder: string[]
  setManualSessionOrder: (order: string[]) => void
  useWebGL: boolean
  setUseWebGL: (enabled: boolean) => void
  fontSize: number
  setFontSize: (size: number) => void
  lineHeight: number
  setLineHeight: (height: number) => void
  letterSpacing: number
  setLetterSpacing: (spacing: number) => void
  fontOption: FontOption
  setFontOption: (option: FontOption) => void
  customFontFamily: string
  setCustomFontFamily: (family: string) => void
  shortcutModifier: ShortcutModifier | 'auto'
  setShortcutModifier: (modifier: ShortcutModifier | 'auto') => void
  showProjectName: boolean
  setShowProjectName: (enabled: boolean) => void
  showLastUserMessage: boolean
  setShowLastUserMessage: (enabled: boolean) => void
  showSessionIdPrefix: boolean
  setShowSessionIdPrefix: (enabled: boolean) => void
  historySessionsExpanded: boolean
  setHistorySessionsExpanded: (expanded: boolean) => void
  hibernatingSessionsExpanded: boolean
  setHibernatingSessionsExpanded: (expanded: boolean) => void
  sidePanelWidth: number
  setSidePanelWidth: (width: number) => void
  projectFilters: string[]
  setProjectFilters: (filters: string[]) => void
  hostFilters: string[]
  setHostFilters: (filters: string[]) => void
  // Sound notifications
  soundOnPermission: boolean
  setSoundOnPermission: (enabled: boolean) => void
  soundOnIdle: boolean
  soundOnFailure: boolean
  setSoundOnFailure: (enabled: boolean) => void
  soundVolume: number
  setSoundVolume: (volume: number) => void
  soundChoices: Record<SoundRole, string>
  setSoundChoice: (role: SoundRole, id: string) => void
  setSoundOnIdle: (enabled: boolean) => void
  notifyOnCompletion: boolean
  setNotifyOnCompletion: (enabled: boolean) => void

  // Command presets
  commandPresets: CommandPreset[]
  setCommandPresets: (presets: CommandPreset[]) => void
  defaultPresetId: string
  setDefaultPresetId: (id: string) => void
  updatePresetCommand: (presetId: string, command: string) => void
  addPreset: (preset: Omit<CommandPreset, 'id' | 'isBuiltIn'>) => void
  removePreset: (presetId: string) => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      selectedSystemUser: null,
      setSelectedSystemUser: (username) => set({
        selectedSystemUser: typeof username === 'string' && username.trim()
          ? username.trim()
          : null,
      }),
      defaultProjectDir: DEFAULT_PROJECT_DIR,
      setDefaultProjectDir: (dir) => set({ defaultProjectDir: dir }),
      defaultCommand: DEFAULT_COMMAND,
      setDefaultCommand: (cmd) => set({ defaultCommand: cmd }),
      lastProjectPath: null,
      setLastProjectPath: (path) => set({ lastProjectPath: path }),
      recentPaths: [],
      addRecentPath: (path) => set((state) => ({
        recentPaths: [path, ...state.recentPaths.filter(p => p !== path)].slice(0, 5),
      })),
      systemUserPaths: {},
      setSystemUserDefaultProjectDir: (systemUser, dir) => set((state) => {
        const key = getSystemUserPathKey(systemUser)
        const current = resolveSystemUserPathPreferences(
          state.systemUserPaths,
          systemUser,
          {
            defaultProjectDir: state.defaultProjectDir,
            lastProjectPath: state.lastProjectPath,
            recentPaths: state.recentPaths,
          }
        )
        return {
          systemUserPaths: {
            ...state.systemUserPaths,
            [key]: {
              ...current,
              defaultProjectDir:
                isSystemUserPathPreferenceAllowed(systemUser, dir)
                  ? dir.trim() || DEFAULT_SYSTEM_USER_PROJECT_DIR
                  : DEFAULT_SYSTEM_USER_PROJECT_DIR,
            },
          },
        }
      }),
      setSystemUserLastProjectPath: (systemUser, path) => set((state) => {
        const key = getSystemUserPathKey(systemUser)
        const current = resolveSystemUserPathPreferences(
          state.systemUserPaths,
          systemUser,
          {
            defaultProjectDir: state.defaultProjectDir,
            lastProjectPath: state.lastProjectPath,
            recentPaths: state.recentPaths,
          }
        )
        return {
          systemUserPaths: {
            ...state.systemUserPaths,
            [key]: {
              ...current,
              lastProjectPath:
                isSystemUserPathPreferenceAllowed(systemUser, path)
                  ? path.trim() || null
                  : null,
            },
          },
        }
      }),
      addSystemUserRecentPath: (systemUser, path) => set((state) => {
        const key = getSystemUserPathKey(systemUser)
        const current = resolveSystemUserPathPreferences(
          state.systemUserPaths,
          systemUser,
          {
            defaultProjectDir: state.defaultProjectDir,
            lastProjectPath: state.lastProjectPath,
            recentPaths: state.recentPaths,
          }
        )
        const trimmedPath = path.trim()
        if (!trimmedPath || !isSystemUserPathPreferenceAllowed(systemUser, trimmedPath)) {
          return state
        }
        return {
          systemUserPaths: {
            ...state.systemUserPaths,
            [key]: {
              ...current,
              recentPaths: [
                trimmedPath,
                ...current.recentPaths.filter((entry) => entry !== trimmedPath),
              ].slice(0, 5),
            },
          },
        }
      }),
      sessionSortMode: 'created',
      setSessionSortMode: (mode) => set({ sessionSortMode: mode }),
      sessionSortDirection: 'desc',
      setSessionSortDirection: (direction) =>
        set({ sessionSortDirection: direction }),
      manualSessionOrder: [],
      setManualSessionOrder: (order) => set({ manualSessionOrder: order }),
      useWebGL: DEFAULT_WEBGL,
      setUseWebGL: (enabled) => set({ useWebGL: enabled }),
      fontSize: 13,
      setFontSize: (size) => set({ fontSize: Math.max(6, Math.min(24, size)) }),
      lineHeight: 1.0,
      setLineHeight: (height) => set({ lineHeight: Math.max(1.0, Math.min(2.0, height)) }),
      letterSpacing: 0,
      setLetterSpacing: (spacing) => set({ letterSpacing: Math.max(-3, Math.min(3, spacing)) }),
      fontOption: 'jetbrains-mono',
      setFontOption: (option) => set({ fontOption: option }),
      customFontFamily: '',
      setCustomFontFamily: (family) => set({ customFontFamily: family.slice(0, 256) }),
      shortcutModifier: 'auto',
      setShortcutModifier: (modifier) => set({ shortcutModifier: modifier }),
      showProjectName: true,
      setShowProjectName: (enabled) => set({ showProjectName: enabled }),
      showLastUserMessage: true,
      setShowLastUserMessage: (enabled) => set({ showLastUserMessage: enabled }),
      showSessionIdPrefix: false,
      setShowSessionIdPrefix: (enabled) => set({ showSessionIdPrefix: enabled }),
      historySessionsExpanded: false,
      setHistorySessionsExpanded: (expanded) => set({ historySessionsExpanded: expanded }),
      hibernatingSessionsExpanded: true,
      setHibernatingSessionsExpanded: (expanded) => set({ hibernatingSessionsExpanded: expanded }),
      sidePanelWidth: SIDE_PANEL_DEFAULT_WIDTH,
      setSidePanelWidth: (width) =>
        set({
          sidePanelWidth: Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(SIDE_PANEL_MAX_WIDTH, width)),
        }),
      projectFilters: [],
      setProjectFilters: (filters) => set({ projectFilters: filters }),
      hostFilters: [],
      setHostFilters: (filters) => set({ hostFilters: filters }),
      // Sound notifications
      soundOnPermission: false,
      setSoundOnPermission: (enabled) => set({ soundOnPermission: enabled }),
      soundOnIdle: false,
      soundOnFailure: false,
      setSoundOnFailure: (enabled) => set({ soundOnFailure: enabled }),
      soundVolume: 0.7,
      setSoundVolume: (soundVolume) => set({ soundVolume }),
      soundChoices: DEFAULT_SOUND_CHOICES,
      setSoundChoice: (role, id) => set((state) => ({ soundChoices: { ...state.soundChoices, [role]: id } })),
      setSoundOnIdle: (enabled) => set({ soundOnIdle: enabled }),
      notifyOnCompletion: true,
      setNotifyOnCompletion: (enabled) => set({ notifyOnCompletion: enabled }),

      // Command presets
      commandPresets: DEFAULT_PRESETS,
      setCommandPresets: (presets) => set({ commandPresets: presets }),
      defaultPresetId: 'claude',
      setDefaultPresetId: (id) => set({ defaultPresetId: id }),
      updatePresetCommand: (presetId, command) => {
        const { commandPresets } = get()
        const updated = commandPresets.map(p =>
          p.id === presetId ? { ...p, command: command.trim().slice(0, 1024) } : p
        )
        set({ commandPresets: updated })
      },
      addPreset: (preset) => {
        const { commandPresets } = get()
        if (commandPresets.length >= MAX_PRESETS) {
          console.warn('[agentboard:settings] Max presets reached')
          return
        }
        const existingIds = new Set(commandPresets.map(p => p.id))
        const newPreset: CommandPreset = {
          ...normalizePreset({ ...preset, id: '', isBuiltIn: false }),
          id: generatePresetId(existingIds),
          isBuiltIn: false,
        }
        set({ commandPresets: [...commandPresets, newPreset] })
      },
      removePreset: (presetId) => {
        const { commandPresets, defaultPresetId } = get()
        const preset = commandPresets.find(p => p.id === presetId)
        if (!preset || preset.isBuiltIn) return
        const filtered = commandPresets.filter(p => p.id !== presetId)
        const newDefault = presetId === defaultPresetId
          ? resolveDefaultPresetId(filtered, defaultPresetId)
          : defaultPresetId
        set({ commandPresets: filtered, defaultPresetId: newDefault })
      },
    }),
    {
      name: 'agentboard-settings',
      storage: createJSONStorage(() => safeStorage),
      version: 16,
      migrate: (persistedState: unknown, version: number) => {
        const state = persistedState as Record<string, unknown>
        delete state.codexSessionMode
        if (version < 8) {
          const selectedSystemUser = typeof state.selectedSystemUser === 'string'
            ? state.selectedSystemUser.trim()
            : ''
          if (selectedSystemUser) {
            const existingPaths = state.systemUserPaths && typeof state.systemUserPaths === 'object'
              ? state.systemUserPaths as Record<string, SystemUserPathPreferences>
              : {}
            state.systemUserPaths = {
              ...existingPaths,
              [getSystemUserPathKey(selectedSystemUser)]: {
                defaultProjectDir:
                  typeof state.defaultProjectDir === 'string' && state.defaultProjectDir.trim()
                    ? state.defaultProjectDir
                    : DEFAULT_SYSTEM_USER_PROJECT_DIR,
                lastProjectPath:
                  typeof state.lastProjectPath === 'string' && state.lastProjectPath.trim()
                    ? state.lastProjectPath
                    : null,
                recentPaths: Array.isArray(state.recentPaths)
                  ? state.recentPaths.filter((path): path is string => typeof path === 'string').slice(0, 5)
                  : [],
              },
            }
          }
        }
        if (version < 9 && state.systemUserPaths && typeof state.systemUserPaths === 'object') {
          const sanitizedPaths: Record<string, SystemUserPathPreferences> = {}
          for (const [systemUser, preferences] of Object.entries(
            state.systemUserPaths as Record<string, SystemUserPathPreferences>
          )) {
            sanitizedPaths[systemUser] = sanitizeSystemUserPathPreferences(
              systemUser,
              preferences
            )
          }
          state.systemUserPaths = sanitizedPaths
        }
        if (
          typeof state.historySessionsExpanded !== 'boolean' &&
          typeof state.inactiveSessionsExpanded === 'boolean'
        ) {
          state.historySessionsExpanded = state.inactiveSessionsExpanded
        }
        if (
          typeof state.hibernatingSessionsExpanded !== 'boolean' &&
          typeof state.snoozedSessionsExpanded === 'boolean'
        ) {
          state.hibernatingSessionsExpanded = state.snoozedSessionsExpanded
        }

        // Helper to migrate old preset format (baseCommand+modifiers) to new (command)
        const migrateOldPreset = (p: Record<string, unknown>): CommandPreset => {
          // Check if already new format
          if (typeof p.command === 'string') {
            return p as unknown as CommandPreset
          }
          // Migrate from baseCommand+modifiers
          const base = typeof p.baseCommand === 'string' ? p.baseCommand.trim() : ''
          const mods = typeof p.modifiers === 'string' ? p.modifiers.trim() : ''
          const command = mods ? `${base} ${mods}` : base
          return {
            id: p.id as string,
            label: p.label as string,
            command: command || 'claude',
            isBuiltIn: p.isBuiltIn as boolean,
            agentType: p.agentType as 'claude' | 'codex' | 'pi' | 'agy' | 'dsh' | undefined,
          }
        }

        if (version === 0 || !Array.isArray(state.commandPresets)) {
          // Migrate from old defaultCommand to new preset system
          const oldCmd = typeof state.defaultCommand === 'string'
            ? state.defaultCommand
            : 'claude'
          const presets: CommandPreset[] = [...DEFAULT_PRESETS]
          let defaultPresetId = 'claude'

          if (oldCmd === 'codex') {
            defaultPresetId = 'codex'
          } else if (oldCmd !== 'claude') {
            const existingIds = new Set(presets.map(p => p.id))
            const customPreset: CommandPreset = {
              id: generatePresetId(existingIds),
              label: 'Migrated',
              command: oldCmd,
              isBuiltIn: false,
            }
            presets.push(customPreset)
            defaultPresetId = customPreset.id
          }

          console.info('[agentboard:settings] Migrated from v0 to v2')
          return {
            ...state,
            commandPresets: presets,
            defaultPresetId,
            defaultCommand: oldCmd,
            recentPaths: [],
          }
        }

        // Migrate v1 presets (baseCommand+modifiers) to v2 (single command)
        const rawPresets = state.commandPresets as Record<string, unknown>[]
        const migratedPresets = rawPresets.map(migrateOldPreset)

        // Validate migrated presets
        const validPresets = migratedPresets.filter(isValidPreset)
        const hasBuiltIns = validPresets.some(p => p.id === 'claude') &&
                           validPresets.some(p => p.id === 'codex')

        if (!hasBuiltIns || validPresets.length === 0) {
          console.warn('[agentboard:settings] Invalid presets, resetting to defaults')
          return {
            ...state,
            commandPresets: DEFAULT_PRESETS,
            defaultPresetId: 'claude',
          }
        }

        const finalPresets = reconcileCommandPresets(validPresets)

        if (
          state.selectedSystemUser !== null &&
          typeof state.selectedSystemUser !== 'string'
        ) {
          state.selectedSystemUser = null
        }

        if (version < 10 && typeof state.notifyOnCompletion !== 'boolean') {
          state.notifyOnCompletion = true
        }

        if (version < 16) {
          // Renamed, so an old width kept in the cloud settings cannot come back either.
          if (typeof state.sidebarWidth === 'number' && state.sidebarWidth !== OLD_SIDEBAR_DEFAULT_WIDTH) {
            state.sidePanelWidth = Math.max(SIDE_PANEL_MIN_WIDTH, state.sidebarWidth)
          }
          delete state.sidebarWidth
          console.info(`[agentboard:settings] Migrated from v${version} to v16`)
        }

        return {
          ...state,
          commandPresets: finalPresets,
          defaultPresetId: resolveDefaultPresetId(
            finalPresets,
            state.defaultPresetId as string
          ),
        }
      },
    }
  )
)

export {
  DEFAULT_PROJECT_DIR,
  DEFAULT_SYSTEM_USER_PROJECT_DIR,
  DEFAULT_COMMAND,
  MAX_PRESETS,
  SIDE_PANEL_MIN_WIDTH,
  SIDE_PANEL_MAX_WIDTH,
  SIDE_PANEL_DEFAULT_WIDTH,
}

/**
 * Returns true once the settings store has finished hydrating from
 * localStorage. Prevents components from reading default (pre-hydration)
 * values like DEFAULT_PRESETS instead of the user's saved settings.
 */
export function useSettingsHasHydrated(): boolean {
  const [hydrated, setHydrated] = useState(useSettingsStore.persist.hasHydrated())

  useEffect(() => {
    const unsub = useSettingsStore.persist.onFinishHydration(() => setHydrated(true))
    // Re-check after subscribing to close the race window where hydration
    // completes between the initial useState and the effect subscription.
    if (useSettingsStore.persist.hasHydrated()) setHydrated(true)
    return unsub
  }, [])

  return hydrated
}
