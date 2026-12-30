/**
 * DiffReviewTab.tsx - Dockview tab header for a single-turn Diff Review panel.
 */
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { FileCode01Icon, XCloseIcon } from '@untitledui-icons/react/line'
import type { DiffReviewTabParams } from './workspaceContext'

export default function DiffReviewTab({
  api,
  containerApi,
  params,
}: IDockviewPanelHeaderProps<DiffReviewTabParams>) {
  const title =
    params.title || (params.turnIndex ? `第 ${params.turnIndex} 轮变更` : '单轮变更审查')

  const close = () => {
    if (containerApi.getPanel(api.id)) api.close()
  }

  return (
    <div
      className="ab-tab flex h-full items-center gap-[7px] pl-[12px] pr-[6px]"
      data-testid="diff-review-tab"
      title={title}
      onAuxClick={(event) => {
        if (event.button === 1) close()
      }}
    >
      <FileCode01Icon className="size-[15px] shrink-0 text-accent" aria-hidden="true" />
      <span className="ab-tab-name max-w-[180px] truncate">{title}</span>
      <button
        type="button"
        aria-label="关闭差异审查"
        className="ab-tab-close flex size-[20px] shrink-0 items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-hover hover:text-primary"
        onClick={(event) => {
          event.stopPropagation()
          close()
        }}
      >
        <XCloseIcon width={12} height={12} aria-hidden="true" />
      </button>
    </div>
  )
}
