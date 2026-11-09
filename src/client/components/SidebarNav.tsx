/**
 * SidebarNav.tsx - View navigation, collapse toggle and footer, after Auto-Claude.
 * Plain-letter shortcuts work unless focus is in a field, which includes xterm.
 */
import { useEffect } from 'react'
import {
  ChevronLeftDoubleIcon,
  ChevronRightDoubleIcon,
  LayoutGrid01Icon,
  Moon01Icon,
  PlusIcon,
  Settings01Icon,
  SunIcon,
  TerminalIcon,
} from '@untitledui-icons/react/line'
import { hasSessionDrag, readSessionDrag } from '../lib/sessionDrag'
import { useWorkspaceStore, type WorkspaceView } from '../stores/workspaceStore'
import { useThemeStore } from '../stores/themeStore'
import { useAppTranslation } from '../i18n/useAppTranslation'

const NAV_ITEMS: Array<{ view: WorkspaceView; shortcut: string; Icon: typeof TerminalIcon }> = [
  { view: 'board', shortcut: 'K', Icon: LayoutGrid01Icon },
  { view: 'terminal', shortcut: 'A', Icon: TerminalIcon },
]

export function SidebarNav({ shortcutsEnabled }: { shortcutsEnabled: boolean }) {
  const { t } = useAppTranslation()
  const view = useWorkspaceStore((state) => state.view)
  const collapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const paneCount = useWorkspaceStore((state) => state.panes.length)
  const setView = useWorkspaceStore((state) => state.setView)
  const toggleSidebar = useWorkspaceStore((state) => state.toggleSidebar)
  const addSession = useWorkspaceStore((state) => state.addSession)

  useEffect(() => {
    if (!shortcutsEnabled) return
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target as HTMLElement | null)?.isContentEditable
      ) {
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
      const item = NAV_ITEMS.find(({ shortcut }) => shortcut === event.key.toUpperCase())
      if (!item) return
      event.preventDefault()
      setView(item.view)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [shortcutsEnabled, setView])

  const toggleLabel = collapsed ? t('workspace.expandSidebar') : t('workspace.collapseSidebar')
  const ToggleIcon = collapsed ? ChevronRightDoubleIcon : ChevronLeftDoubleIcon

  return (
    <div className={`shrink-0 border-b border-border py-2 ${collapsed ? 'px-2' : 'px-3'}`}>
      <div className={`mb-1 flex ${collapsed ? 'justify-center' : 'justify-end'}`}>
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={toggleLabel}
          title={toggleLabel}
          data-testid="sidebar-toggle"
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
        >
          <ToggleIcon width={16} height={16} />
        </button>
      </div>
      <nav className="space-y-0.5" aria-label={t('workspace.viewSwitch')}>
        {NAV_ITEMS.map(({ view: item, shortcut, Icon }) => {
          const active = item === view
          const label = t(`workspace.${item}`)
          return (
            <button
              key={item}
              type="button"
              data-testid={`view-tab-${item}`}
              aria-current={active ? 'page' : undefined}
              aria-keyshortcuts={shortcut}
              title={collapsed ? `${label} (${shortcut})` : undefined}
              onClick={() => setView(item)}
              onDragOver={(event) => {
                if (item === 'terminal' && hasSessionDrag(event)) event.preventDefault()
              }}
              onDrop={(event) => {
                if (item !== 'terminal') return
                event.preventDefault()
                const sessionId = readSessionDrag(event)
                if (sessionId) addSession(sessionId)
              }}
              className={`flex w-full items-center rounded-lg text-sm transition-colors hover:bg-hover hover:text-accent ${
                active ? 'bg-hover text-accent' : 'text-primary'
              } ${collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2'}`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && (
                <>
                  <span className="flex-1 text-left">{label}</span>
                  {item === 'terminal' && paneCount > 0 && <span className="text-[11px] tabular-nums text-muted">{paneCount}</span>}
                  <kbd className="rounded-md border border-border bg-surface px-1.5 font-mono text-[10px] text-muted">{shortcut}</kbd>
                </>
              )}
            </button>
          )
        })}
      </nav>
    </div>
  )
}

export function SidebarFooter({ onOpenSettings, onNewSession }: { onOpenSettings: () => void; onNewSession: () => void }) {
  const { t } = useAppTranslation()
  const collapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const themeLabel = theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')
  return (
    <div className={`shrink-0 space-y-2 border-t border-border ${collapsed ? 'p-2' : 'p-3'}`}>
      <button
        type="button"
        onClick={onOpenSettings}
        title={collapsed ? t('terminal.settings') : undefined}
        aria-label={t('terminal.settings')}
        className={`flex w-full items-center rounded-lg py-1.5 text-sm text-secondary hover:bg-hover hover:text-primary ${collapsed ? 'justify-center' : 'gap-2 px-2'}`}
      >
        <Settings01Icon className="h-4 w-4 shrink-0" />
        {!collapsed && t('terminal.settings')}
      </button>
      <button
        type="button"
        onClick={toggleTheme}
        title={themeLabel}
        aria-label={themeLabel}
        data-testid="theme-toggle"
        className={`flex w-full items-center rounded-lg py-1.5 text-sm text-secondary hover:bg-hover hover:text-primary ${collapsed ? 'justify-center' : 'gap-2 px-2'}`}
      >
        {theme === 'dark' ? <SunIcon className="h-4 w-4 shrink-0" /> : <Moon01Icon className="h-4 w-4 shrink-0" />}
        {!collapsed && themeLabel}
      </button>
      <button
        type="button"
        onClick={onNewSession}
        title={collapsed ? t('header.newSession') : undefined}
        aria-label={t('header.newSession')}
        data-testid="sidebar-new-session"
        className={`flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2 text-sm font-medium text-accent-foreground hover:bg-accent/90 ${collapsed ? 'px-0' : 'px-2.5'}`}
      >
        <PlusIcon className="h-4 w-4 shrink-0" />
        {!collapsed && t('header.newSession')}
      </button>
    </div>
  )
}
