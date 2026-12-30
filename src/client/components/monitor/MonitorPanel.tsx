/**
 * MonitorPanel.tsx - The resource monitor in the sidebar: host metrics trends
 * plus seat-level ACP token & subscription quota usage attribution.
 */
import { useState } from 'react'
import {
  ArrowLeftIcon,
  LineChartUp02Icon,
  ListIcon,
  RefreshCw01Icon,
  Server01Icon,
  Settings01Icon,
} from '@untitledui-icons/react/line'
import { useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { PanelHeader, PanelIconButton } from '../PanelHeader'
import MonitorCharts from './MonitorCharts'
import MonitorHostManager from './MonitorHostManager'
import MonitorList from './MonitorList'
import MonitorSettings from './MonitorSettings'
import SeatUsagePanel from './SeatUsagePanel'

type SubPage = 'hosts' | 'settings'
type MonitorTab = 'hosts' | 'usage'

export interface MonitorPanelProps {
  systemUser?: string
}

export default function MonitorPanel({ systemUser = '' }: MonitorPanelProps) {
  const { t } = useAppTranslation()
  const [activeTab, setActiveTab] = useState<MonitorTab>('hosts')
  const [subPage, setSubPage] = useState<SubPage | null>(null)
  const [sampleTrigger, setSampleTrigger] = useState(0)
  const [sampling, setSampling] = useState(false)
  const layout = useMonitorPrefsStore((state) => state.layout)
  const set = useMonitorPrefsStore((state) => state.set)

  if (subPage && activeTab === 'hosts') {
    return (
      <div className="flex h-full flex-col" data-testid="monitor-panel">
        <header className="flex h-[48px] shrink-0 items-center gap-[4px] border-b border-border px-[4px] md:h-[34px] md:px-[8px]">
          <PanelIconButton icon={ArrowLeftIcon} label={t('workspace.monitor.back')} onClick={() => setSubPage(null)} testId="monitor-back" />
          <h2 className="min-w-0 flex-1 truncate text-[16px] font-medium text-primary md:text-[13px]">
            {subPage === 'hosts' ? t('workspace.monitor.manageHosts') : t('workspace.monitor.settings')}
          </h2>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[16px] py-[12px]">
          {subPage === 'hosts' ? <MonitorHostManager /> : <MonitorSettings />}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col" data-testid="monitor-panel">
      <PanelHeader title={t('workspace.activity.monitor')}>
        {activeTab === 'hosts' ? (
          <>
            <PanelIconButton icon={ListIcon} label={t('workspace.monitor.layoutList')} pressed={layout === 'list'} onClick={() => set({ layout: 'list' })} testId="monitor-layout-list" />
            <PanelIconButton icon={LineChartUp02Icon} label={t('workspace.monitor.layoutChart')} pressed={layout === 'chart'} onClick={() => set({ layout: 'chart' })} testId="monitor-layout-chart" />
            <span className="mx-[6px] h-[14px] w-px bg-border" />
            <PanelIconButton icon={Server01Icon} label={t('workspace.monitor.manageHosts')} onClick={() => setSubPage('hosts')} testId="monitor-open-hosts" />
            <PanelIconButton icon={Settings01Icon} label={t('workspace.monitor.settings')} onClick={() => setSubPage('settings')} testId="monitor-open-settings" />
          </>
        ) : (
          <PanelIconButton
            icon={RefreshCw01Icon}
            label={sampling ? '采样中' : '刷新订阅额度'}
            onClick={() => setSampleTrigger((n) => n + 1)}
            testId="monitor-usage-sample"
          />
        )}
      </PanelHeader>

      <div
        role="tablist"
        aria-label="监控视图"
        className="flex shrink-0 border-b border-border px-[10px]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'hosts'}
          data-testid="monitor-tab-hosts"
          onClick={() => setActiveTab('hosts')}
          className={`relative px-[10px] py-[7px] text-[12px] transition-colors ${
            activeTab === 'hosts'
              ? 'font-medium text-primary after:absolute after:inset-x-[10px] after:bottom-0 after:h-[2px] after:bg-accent'
              : 'text-muted hover:text-secondary'
          }`}
        >
          主机监控
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'usage'}
          data-testid="monitor-tab-usage"
          onClick={() => {
            setSubPage(null)
            setActiveTab('usage')
          }}
          className={`relative px-[10px] py-[7px] text-[12px] transition-colors ${
            activeTab === 'usage'
              ? 'font-medium text-primary after:absolute after:inset-x-[10px] after:bottom-0 after:h-[2px] after:bg-accent'
              : 'text-muted hover:text-secondary'
          }`}
        >
          席位用量
        </button>
      </div>

      {activeTab === 'hosts' ? (
        layout === 'chart' ? <MonitorCharts /> : <MonitorList />
      ) : (
        <SeatUsagePanel
          systemUser={systemUser}
          sampleTrigger={sampleTrigger}
          onSamplingChange={setSampling}
        />
      )}
    </div>
  )
}
