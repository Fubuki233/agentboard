/**
 * ActivityBar.tsx - The narrow icon column that chooses the sidebar panel: at the far
 * left of the desktop layout, and inside the drawer on phones.
 */
import type { ComponentType, ReactNode, SVGProps } from 'react'
import {
  ActivityIcon,
  ClockIcon,
  FolderIcon,
  Globe01Icon,
  MessageSquare01Icon,
  Moon01Icon,
  Settings01Icon,
  SunIcon,
  TerminalIcon,
} from '@untitledui-icons/react/line'
import { useMonitorAlert } from '../hooks/useMonitorAlert'
import { useThemeStore } from '../stores/themeStore'
import type { SidebarView } from '../stores/workspaceStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import AccountMenu, { type AccountMenuProps } from './AccountMenu'
import { ALERT_DOT } from './monitor/monitorStyles'

interface ItemProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  label: string
  testId: string
  onClick: () => void
  /** Set on items that open something; true while it is open. */
  open?: boolean
  /** The terminal opens a panel elsewhere, so it is filled instead of marked at the edge. */
  filled?: boolean
  children?: ReactNode
}

function Item({ icon: Icon, label, testId, onClick, open, filled = false, children }: ItemProps) {
  const marked = open && !filled
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={open}
      title={label}
      data-testid={testId}
      className={`group relative flex h-[48px] w-full shrink-0 items-center justify-center transition-colors md:h-[44px] ${
        open ? 'text-primary' : 'text-muted hover:text-primary'
      }`}
    >
      {marked && <span className="absolute left-0 top-[10px] h-[28px] w-[2px] bg-primary md:top-[8px]" />}
      <span className={`flex size-[34px] items-center justify-center rounded-[6px] ${open && filled ? 'bg-hover' : ''}`}>
        <Icon className="size-[24px] md:size-[22px]" />
      </span>
      {children}
    </button>
  )
}

function MonitorDot() {
  const alert = useMonitorAlert()
  if (!alert) return null
  return (
    <span
      data-testid="activity-monitor-dot"
      className={`absolute left-[35px] top-[9px] size-[8px] rounded-full ring-2 ring-sidebar md:left-[31px] md:size-[7px] ${ALERT_DOT[alert]}`}
    />
  )
}

interface ActivityBarProps {
  /** The panel on show, null while the sidebar is collapsed. */
  openView: SidebarView | null
  onSelectView: (view: SidebarView) => void
  terminalOpen: boolean
  /** Sessions and chats waiting for the user. */
  attentionCount: number
  /** Absent where there is no terminal panel to open. */
  onToggleTerminal?: () => void
  onOpenSettings: () => void
  account: AccountMenuProps
}

export default function ActivityBar({
  openView,
  onSelectView,
  terminalOpen,
  attentionCount,
  onToggleTerminal,
  onOpenSettings,
  account,
}: ActivityBarProps) {
  const { t } = useAppTranslation()
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const viewProps = (view: SidebarView) => ({
    label: t(`workspace.activity.${view}`),
    testId: `activity-${view}`,
    open: openView === view,
    onClick: () => onSelectView(view),
  })

  return (
    <nav
      aria-label={t('workspace.activity.label')}
      data-testid="activity-bar"
      className="flex h-full w-[56px] shrink-0 flex-col border-r border-border bg-sidebar md:w-[48px] md:pb-[8px] md:pt-[4px]"
    >
      <Item icon={MessageSquare01Icon} {...viewProps('sessions')}>
        {attentionCount > 0 && (
          <span
            data-testid="activity-attention-count"
            className="absolute left-[31px] top-[6px] flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-approval px-[4px] text-[11px] font-bold tabular-nums text-accent-foreground md:left-[27px] md:top-[4px] md:text-[10px]"
          >
            {attentionCount}
          </span>
        )}
      </Item>
      <Item icon={FolderIcon} {...viewProps('files')} />
      <Item icon={Globe01Icon} {...viewProps('ports')} />
      <Item icon={ActivityIcon} {...viewProps('monitor')}>
        <MonitorDot />
      </Item>
      <Item icon={ClockIcon} {...viewProps('automations')} />
      {onToggleTerminal && (
        <>
          <span className="mx-auto my-[6px] h-px w-[24px] shrink-0 bg-border md:w-[20px]" />
          <Item
            icon={TerminalIcon}
            label={t('workspace.activity.terminal')}
            testId="toggle-bottom-terminal"
            open={terminalOpen}
            filled
            onClick={onToggleTerminal}
          />
        </>
      )}
      <span className="flex-1" />
      <Item
        icon={theme === 'dark' ? SunIcon : Moon01Icon}
        label={theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}
        testId="theme-toggle"
        onClick={toggleTheme}
      />
      <AccountMenu {...account} />
      <Item icon={Settings01Icon} label={t('terminal.settings')} testId="activity-settings" onClick={onOpenSettings} />
    </nav>
  )
}
