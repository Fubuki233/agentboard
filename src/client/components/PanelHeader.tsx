/**
 * PanelHeader.tsx - The title row every sidebar panel starts with, and its icon buttons.
 */
import type { ComponentType, ReactNode, SVGProps } from 'react'

export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex h-[34px] shrink-0 items-center gap-[2px] border-b border-border pl-[16px] pr-[8px]">
      <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-primary">{title}</h2>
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
      className={`flex size-[26px] shrink-0 items-center justify-center rounded-[6px] transition-colors hover:bg-hover hover:text-primary disabled:opacity-40 ${
        pressed ? 'bg-hover text-primary' : 'text-secondary'
      }`}
    >
      <Icon width={15} height={15} className={spinning ? 'animate-spin' : undefined} />
    </button>
  )
}
