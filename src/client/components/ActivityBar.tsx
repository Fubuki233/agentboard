/**
 * ActivityBar.tsx - The narrow icon column at the far left of the desktop layout.
 * An icon opens its sidebar panel, and closes it when that panel is already open.
 */
import type { ComponentType, ReactNode, SVGProps } from 'react'
import {
  ActivityIcon,
  FolderIcon,
  Globe01Icon,
  MessageSquare01Icon,
  Moon01Icon,
  Settings01Icon,
  SunIcon,
  TerminalIcon,
} from '@untitledui-icons/react/line'
import type { MeterTone } from '../lib/systemMetrics'
import { worstTone } from '../lib/monitorSeries'
import { useHostMetricsStore } from '../stores/hostMetricsStore'
import { useThemeStore } from '../stores/themeStore'
import { useWorkspaceStore, type SidebarView } from '../stores/workspaceStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import AccountMenu, { type AccountMenuProps } from './AccountMenu'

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
      className={`group relative flex h-[44px] w-[48px] shrink-0 items-center justify-center transition-colors ${
        open ? 'text-primary' : 'text-muted hover:text-primary'
      }`}
    >
      {marked && <span className="absolute left-0 top-[8px] h-[28px] w-[2px] bg-primary" />}
      <span className={`flex size-[34px] items-center justify-center rounded-[6px] ${open && filled ? 'bg-hover' : ''}`}>
        <Icon width={22} height={22} />
      </span>
      {children}
    </button>
  )
}

/** Shown while a machine is offline or one of its headline readings is high. */
function MonitorDot() {
  const tone = useHostMetricsStore((state) => {
    const online = state.hosts.filter((host) => host.status !== 'error')
    const tones: MeterTone[] = online.map((host) => worstTone(state.metrics[host.id] ?? null))
    if (tones.includes('danger')) return 'danger'
    return tones.includes('warn') || online.length < state.hosts.length ? 'warn' : null
  })
  if (!tone) return null
  return (
    <span
      data-testid="activity-monitor-dot"
      className={`absolute left-[31px] top-[9px] size-[7px] rounded-full ring-2 ring-sidebar ${
        tone === 'danger' ? 'bg-danger' : 'bg-[color:var(--warn)]'
      }`}
    />
  )
}

interface ActivityBarProps {
  /** Sessions and chats waiting for the user. */
  attentionCount: number
  /** Absent where there is no terminal panel to open. */
  onToggleTerminal?: () => void
  onOpenSettings: () => void
  account: AccountMenuProps
}

export default function ActivityBar({ attentionCount, onToggleTerminal, onOpenSettings, account }: ActivityBarProps) {
  const { t } = useAppTranslation()
  const openView = useWorkspaceStore((state) => (state.sidebarCollapsed ? null : state.sidebarView))
  const selectView = useWorkspaceStore((state) => state.selectSidebarView)
  const terminalOpen = useWorkspaceStore((state) => state.bottomTerminalOpen)
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const viewProps = (view: SidebarView) => ({
    label: t(`workspace.activity.${view}`),
    testId: `activity-${view}`,
    open: openView === view,
    onClick: () => selectView(view),
  })

  return (
    <nav
      aria-label={t('workspace.activity.label')}
      data-testid="activity-bar"
      className="flex h-full w-[48px] shrink-0 flex-col border-r border-border bg-sidebar pt-[4px]"
    >
      <Item icon={MessageSquare01Icon} {...viewProps('sessions')}>
        {attentionCount > 0 && (
          <span
            data-testid="activity-attention-count"
            className="absolute left-[27px] top-[4px] flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-approval px-[4px] text-[10px] font-bold tabular-nums text-accent-foreground"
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
      {onToggleTerminal && (
        <>
          <span className="mx-auto my-[6px] h-px w-[20px] shrink-0 bg-border" />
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
