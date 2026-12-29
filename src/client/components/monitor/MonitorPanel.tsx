/**
 * MonitorPanel.tsx - The resource monitor in the sidebar: small trends of every
 * machine or large charts of one, plus machine management and status bar settings.
 */
import { useState } from 'react'
import { ArrowLeftIcon, LineChartUp02Icon, ListIcon, Server01Icon, Settings01Icon } from '@untitledui-icons/react/line'
import { useMonitorPrefsStore } from '../../stores/monitorPrefsStore'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { PanelHeader, PanelIconButton } from '../PanelHeader'
import MonitorCharts from './MonitorCharts'
import MonitorHostManager from './MonitorHostManager'
import MonitorList from './MonitorList'
import MonitorSettings from './MonitorSettings'

type SubPage = 'hosts' | 'settings'

export default function MonitorPanel() {
  const { t } = useAppTranslation()
  const [subPage, setSubPage] = useState<SubPage | null>(null)
  const layout = useMonitorPrefsStore((state) => state.layout)
  const set = useMonitorPrefsStore((state) => state.set)

  if (subPage) {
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
        <PanelIconButton icon={ListIcon} label={t('workspace.monitor.layoutList')} pressed={layout === 'list'} onClick={() => set({ layout: 'list' })} testId="monitor-layout-list" />
        <PanelIconButton icon={LineChartUp02Icon} label={t('workspace.monitor.layoutChart')} pressed={layout === 'chart'} onClick={() => set({ layout: 'chart' })} testId="monitor-layout-chart" />
        <span className="mx-[6px] h-[14px] w-px bg-border" />
        <PanelIconButton icon={Server01Icon} label={t('workspace.monitor.manageHosts')} onClick={() => setSubPage('hosts')} testId="monitor-open-hosts" />
        <PanelIconButton icon={Settings01Icon} label={t('workspace.monitor.settings')} onClick={() => setSubPage('settings')} testId="monitor-open-settings" />
      </PanelHeader>
      {layout === 'chart' ? <MonitorCharts /> : <MonitorList />}
    </div>
  )
}
