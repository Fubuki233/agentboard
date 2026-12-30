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
import { meterTone } from '../lib/systemMetrics'
import { LOCAL_HOST_ID, useHostMetricsStore } from '../stores/hostMetricsStore'
import { useThemeStore } from '../stores/themeStore'
import type { SidebarView } from '../stores/workspaceStore'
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

const CPU_SPARK_WIDTH = 28
const CPU_SPARK_HEIGHT = 10
const CPU_SPARK_SAMPLES = 16

function buildCpuSparkline(values: readonly number[]): { line: string; area: string } {
  const series = values.length === 1 ? [values[0]!, values[0]!] : values
  const count = series.length
  const points = series.map((raw, idx) => {
    const clamped = Math.max(0, Math.min(100, raw))
    const x = count > 1 ? (idx / (count - 1)) * CPU_SPARK_WIDTH : CPU_SPARK_WIDTH
    // Keep stroke within [1, height - 1] so 0% and 100% remain visible inside the box.
    const y = CPU_SPARK_HEIGHT - 1 - (clamped / 100) * (CPU_SPARK_HEIGHT - 2)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const line = `M ${points.join(' L ')}`
  const area = `${line} L ${CPU_SPARK_WIDTH},${CPU_SPARK_HEIGHT} L 0,${CPU_SPARK_HEIGHT} Z`
  return { line, area }
}

function MonitorCpuItem({
  label,
  testId,
  open,
  onClick,
}: {
  label: string
  testId: string
  open: boolean
  onClick: () => void
}) {
  const localHostId = useHostMetricsStore(
    (state) => state.hosts.find((host) => host.source === 'local')?.id ?? LOCAL_HOST_ID
  )
  const metrics = useHostMetricsStore((state) => state.metrics[localHostId] ?? null)
  const samples = useHostMetricsStore((state) => state.samples[localHostId])

  const cpuPercent =
    metrics?.cpu && Number.isFinite(metrics.cpu.percent)
      ? Math.max(0, Math.min(100, Math.round(metrics.cpu.percent)))
      : null
  const tone = meterTone(cpuPercent)

  const recentCpu: number[] = []
  if (samples && samples.length > 0) {
    const slice = samples.slice(-CPU_SPARK_SAMPLES)
    for (const item of slice) {
      if (item.cpu && Number.isFinite(item.cpu.percent)) {
        recentCpu.push(item.cpu.percent)
      }
    }
  }
  if (recentCpu.length === 0 && cpuPercent !== null) {
    recentCpu.push(cpuPercent)
  }

  const textTone =
    tone === 'danger'
      ? 'text-danger'
      : tone === 'warn'
        ? 'text-[color:var(--warn)]'
        : open
          ? 'text-primary'
          : 'text-secondary group-hover:text-primary'

  const sparkTone =
    tone === 'danger'
      ? 'text-danger'
      : tone === 'warn'
        ? 'text-[color:var(--warn)]'
        : 'text-accent'

  const title = cpuPercent !== null ? `${label} (CPU ${cpuPercent}%)` : label

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={open}
      title={title}
      data-testid={testId}
      className={`group relative flex h-[48px] w-full shrink-0 items-center justify-center transition-colors md:h-[44px] ${
        open ? 'text-primary' : 'text-muted hover:text-primary'
      }`}
    >
      {open && <span className="absolute left-0 top-[10px] h-[28px] w-[2px] bg-primary md:top-[8px]" />}
      {cpuPercent === null ? (
        <span className="flex size-[34px] items-center justify-center rounded-[6px]">
          <ActivityIcon className="size-[24px] md:size-[22px]" />
        </span>
      ) : (
        <span
          className={`flex h-[32px] w-[36px] flex-col items-center justify-between overflow-hidden rounded-[6px] border pt-[3px] transition-colors md:h-[30px] md:w-[34px] ${
            open
              ? 'border-primary/35 bg-hover/70'
              : 'border-border/80 bg-surface/60 group-hover:border-primary/25'
          }`}
        >
          <span
            data-testid="activity-monitor-cpu"
            className={`px-[1px] font-semibold leading-none tracking-tight tabular-nums ${
              cpuPercent >= 100 ? 'text-[9px]' : 'text-[10px]'
            } ${textTone}`}
          >
            {cpuPercent}%
          </span>
          {(() => {
            const { line, area } = buildCpuSparkline(recentCpu)
            return (
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${CPU_SPARK_WIDTH} ${CPU_SPARK_HEIGHT}`}
                preserveAspectRatio="none"
                className={`h-[11px] w-full shrink-0 ${sparkTone}`}
              >
                <path d={area} fill="currentColor" fillOpacity="0.22" />
                <path
                  d={line}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )
          })()}
        </span>
      )}
    </button>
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
      <MonitorCpuItem {...viewProps('monitor')} />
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
