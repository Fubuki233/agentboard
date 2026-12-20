/**
 * SidebarNav.tsx - View navigation, collapse toggle and footer, after Auto-Claude.
 * Plain-letter shortcuts work unless focus is in a field, which includes xterm.
 */
import { useEffect } from 'react'
import {
  ChevronLeftDoubleIcon,
  ChevronRightDoubleIcon,
  Moon01Icon,
  PlusIcon,
  Settings01Icon,
  SunIcon,
} from '@untitledui-icons/react/line'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useThemeStore } from '../stores/themeStore'
import { useAppTranslation } from '../i18n/useAppTranslation'

export function SidebarNav({
  shortcutsEnabled,
  onNewChat,
}: {
  shortcutsEnabled: boolean
  onNewChat?: () => void
}) {
  const { t } = useAppTranslation()
  const collapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const setView = useWorkspaceStore((state) => state.setView)
  const toggleSidebar = useWorkspaceStore((state) => state.toggleSidebar)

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
      if (event.key.toUpperCase() !== 'A') return
      event.preventDefault()
      setView('terminal')
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [shortcutsEnabled, setView])

  const toggleLabel = collapsed ? t('workspace.expandSidebar') : t('workspace.collapseSidebar')
  const ToggleIcon = collapsed ? ChevronRightDoubleIcon : ChevronLeftDoubleIcon

  return (
    <div className={`shrink-0 pt-2.5 pb-1 ${collapsed ? 'px-2' : 'px-3'}`}>
      <div className={collapsed ? 'flex flex-col items-center gap-1' : 'flex items-center justify-end gap-1.5'}>
        {!collapsed && onNewChat && (
          <button
            type="button"
            onClick={onNewChat}
            data-testid="sidebar-new-chat"
            className="flex h-11 flex-1 items-center justify-start gap-2.5 rounded-lg border border-border bg-surface px-3 text-sm font-normal text-primary transition-colors hover:bg-hover md:h-9 md:text-[13.5px]"
          >
            <PlusIcon className="h-4 w-4 shrink-0 text-secondary" />
            <span>新建聊天</span>
          </button>
        )}
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={toggleLabel}
          title={toggleLabel}
          data-testid="sidebar-toggle"
          className="flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-primary"
        >
          <ToggleIcon width={16} height={16} />
        </button>
      </div>
    </div>
  )
}

export function SidebarFooter({
  onOpenSettings,
  onNewSession,
  onNewChat,
  hideNewSession = false,
}: {
  onOpenSettings: () => void
  onNewSession: () => void
  onNewChat?: () => void
  hideNewSession?: boolean
}) {
  const { t } = useAppTranslation()
  const collapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const themeLabel = theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')
  return (
    <div className={`shrink-0 space-y-2 ${collapsed ? 'border-t border-border-subtle p-2' : 'px-3 py-2.5'}`}>
      <div className={collapsed ? 'space-y-1.5' : 'flex items-center justify-between gap-1'}>
        <button
          type="button"
          onClick={onOpenSettings}
          title={t('terminal.settings')}
          aria-label={t('terminal.settings')}
          className={`flex items-center rounded-lg text-[13.5px] text-secondary transition-colors hover:bg-hover hover:text-primary ${
            collapsed ? 'w-full justify-center py-1.5' : 'flex-1 justify-start gap-2.5 px-2 py-1.5'
          }`}
        >
          <Settings01Icon className="h-4 w-4 shrink-0 text-muted" />
          {!collapsed && <span>{t('terminal.settings')}</span>}
        </button>
        <button
          type="button"
          onClick={toggleTheme}
          title={themeLabel}
          aria-label={themeLabel}
          data-testid="theme-toggle"
          className={`flex items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-primary ${
            collapsed ? 'w-full py-1.5' : 'h-8 w-8 shrink-0'
          }`}
        >
          {theme === 'dark' ? <SunIcon className="h-4 w-4 shrink-0" /> : <Moon01Icon className="h-4 w-4 shrink-0" />}
        </button>
      </div>
      {(collapsed || !hideNewSession) && (
        <button
          type="button"
          onClick={collapsed && onNewChat ? onNewChat : onNewSession}
          title={collapsed ? (onNewChat ? '新建聊天' : t('header.newSession')) : undefined}
          aria-label={collapsed && onNewChat ? '新建聊天' : t('header.newSession')}
          data-testid="sidebar-new-session"
          className={`flex w-full items-center justify-center gap-2 rounded-lg border border-border bg-surface py-2 text-[13px] font-medium text-primary transition-colors hover:bg-hover ${collapsed ? 'px-0' : 'px-2.5'}`}
        >
          <PlusIcon className="h-4 w-4 shrink-0" />
          {!collapsed && t('header.newSession')}
        </button>
      )}
    </div>
  )
}
