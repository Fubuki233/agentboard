/**
 * PanelHeader.tsx - The title row every sidebar panel starts with, and its icon buttons.
 */
import type { ComponentType, ReactNode, SVGProps } from 'react'

export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex h-[48px] shrink-0 items-center border-b border-border pl-[16px] pr-[4px] md:h-[34px] md:gap-[2px] md:pr-[8px]">
      <h2 className="min-w-0 flex-1 truncate text-[16px] font-medium text-primary md:text-[13px]">{title}</h2>
      {children}
    </header>
  )
}

interface PanelIconButtonProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  label: string
  onClick: () => void
  /** Set on buttons that choose a view, true for the one shown. */
  pressed?: boolean
  disabled?: boolean
  spinning?: boolean
  testId?: string
}

export function PanelIconButton({ icon: Icon, label, onClick, pressed, disabled, spinning, testId }: PanelIconButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      data-testid={testId}
      className={`group flex size-[44px] shrink-0 items-center justify-center transition-colors hover:text-primary disabled:opacity-40 md:size-[26px] ${
        pressed ? 'text-primary' : 'text-secondary'
      }`}
    >
      <span className={`flex size-[34px] items-center justify-center rounded-[8px] group-hover:bg-hover md:size-full md:rounded-[6px] ${pressed ? 'bg-hover' : ''}`}>
        <Icon className={`size-[19px] md:size-[15px] ${spinning ? 'animate-spin' : ''}`} />
      </span>
    </button>
  )
}
