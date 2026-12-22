/**
 * ComposerOptionPicker.tsx - The composer's inline pickers (model, effort, mode, and on
 * the new-session page the agent and folder): a bottom sheet on phones, a menu above or
 * below the button on desktop.
 */
import { useEffect, useMemo, type ReactNode } from 'react'
import {
  CheckIcon,
  ChevronDownIcon,
  CpuChip01Icon,
  ShieldTickIcon,
  Sliders01Icon,
  XCloseIcon,
  ZapIcon,
} from '@untitledui-icons/react/line'
import type { AcpOptionChoice, AcpOptionGroup } from '@shared/acp'

export interface NormalizedOptionGroup {
  label?: string
  choices: AcpOptionChoice[]
}

export function normalizeOptionGroups(options: Array<AcpOptionChoice | AcpOptionGroup>): NormalizedOptionGroup[] {
  const groups: NormalizedOptionGroup[] = []
  let loose: AcpOptionChoice[] = []
  const flushLoose = () => {
    if (loose.length > 0) {
      groups.push({ choices: loose })
      loose = []
    }
  }
  for (const item of options) {
    if ('options' in item && Array.isArray(item.options)) {
      flushLoose()
      if (item.options.length > 0) {
        groups.push({ label: item.name, choices: item.options })
      }
    } else {
      loose.push(item as AcpOptionChoice)
    }
  }
  flushLoose()
  return groups
}

function PickerCategoryIcon({ kind, className }: { kind: 'model' | 'effort' | 'mode' | 'other'; className?: string }) {
  switch (kind) {
    case 'model':
      return <CpuChip01Icon className={className} />
    case 'effort':
      return <ZapIcon className={className} />
    case 'mode':
      return <ShieldTickIcon className={className} />
    default:
      return <Sliders01Icon className={className} />
  }
}

export function resolveOptionKind(opt: { id: string; name: string; category?: string }): 'model' | 'effort' | 'mode' | 'other' {
  const hay = `${opt.category ?? ''} ${opt.id} ${opt.name}`.toLowerCase()
  if (hay.includes('model')) return 'model'
  if (hay.includes('thought') || hay.includes('reason') || hay.includes('effort')) return 'effort'
  if (hay.includes('mode')) return 'mode'
  return 'other'
}

export default function ComposerOptionPicker({
  id,
  label,
  kind,
  currentValue,
  groups,
  disabled,
  open,
  onToggle,
  onClose,
  onSelect,
  icon,
  renderChoiceIcon,
  isChoiceDisabled,
  footer,
  menuPlacement = 'above',
}: {
  id: string
  label: string
  kind: 'model' | 'effort' | 'mode' | 'other'
  currentValue: string
  groups: NormalizedOptionGroup[]
  disabled?: boolean
  open: boolean
  onToggle: () => void
  onClose: () => void
  onSelect: (value: string) => void
  /** Replaces the category icon on the button. */
  icon?: ReactNode
  renderChoiceIcon?: (choice: AcpOptionChoice) => ReactNode
  isChoiceDisabled?: (choice: AcpOptionChoice) => boolean
  /** Actions below the choices; with one, the picker shows even without choices. */
  footer?: ReactNode
  menuPlacement?: 'above' | 'below'
}) {
  const allChoices = useMemo(() => groups.flatMap((g) => g.choices), [groups])
  const currentChoice = allChoices.find((c) => c.value === currentValue) ?? allChoices[0]

  useEffect(() => {
    if (!open) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [open, onClose])

  if (allChoices.length === 0 && !footer) return null

  return (
    <div className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={`composer-picker-${id}`}
        onClick={onToggle}
        className={`inline-flex h-9 max-w-[190px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 md:h-8 md:max-w-[230px] md:px-2.5 md:text-[13px] ${
          open
            ? 'bg-hover text-primary'
            : 'text-secondary hover:bg-hover hover:text-primary'
        }`}
      >
        {icon ?? <PickerCategoryIcon kind={kind} className="h-3.5 w-3.5 shrink-0 text-muted" />}
        <span className="truncate">{currentChoice?.name ?? currentValue}</span>
        <ChevronDownIcon
          className={`h-3 w-3 shrink-0 text-muted transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/45 md:bg-transparent"
            onClick={onClose}
            aria-hidden="true"
          />
          <div
            role="listbox"
            aria-label={label}
            data-testid={`composer-picker-menu-${id}`}
            className={`fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col rounded-t-2xl border-t border-border bg-elevated shadow-2xl md:absolute md:inset-x-auto md:left-0 md:max-h-80 md:w-[272px] md:rounded-xl md:border ${
              menuPlacement === 'below' ? 'md:bottom-auto md:top-full md:mt-2' : 'md:bottom-full md:mb-2'
            }`}
          >
            {/* Mobile sheet handle & header */}
            <div className="flex shrink-0 flex-col items-center border-b border-border-subtle px-4 pt-2.5 pb-2 md:hidden">
              <span className="mb-2 h-1 w-9 rounded-full bg-border" aria-hidden="true" />
              <div className="flex w-full items-center justify-between">
                <span className="text-sm font-semibold text-primary">{label}</span>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭菜单"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
                >
                  <XCloseIcon className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Desktop compact header */}
            <div className="hidden shrink-0 items-center gap-1.5 border-b border-border-subtle px-3 py-1.5 text-[11px] font-medium text-muted md:flex">
              {icon ?? <PickerCategoryIcon kind={kind} className="h-3.5 w-3.5 shrink-0" />}
              <span>{label}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-1.5">
              {groups.map((group, groupIdx) => (
                <div key={group.label ?? `g-${groupIdx}`} className={groupIdx > 0 ? 'mt-1.5 border-t border-border-subtle pt-1.5' : ''}>
                  {group.label && (
                    <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted">
                      {group.label}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {group.choices.map((choice) => {
                      const active = choice.value === currentValue
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          role="option"
                          aria-selected={active}
                          disabled={isChoiceDisabled?.(choice)}
                          data-testid={`composer-option-${id}-${choice.value}`}
                          onClick={() => {
                            onSelect(choice.value)
                            onClose()
                          }}
                          className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40 md:min-h-0 md:px-2.5 md:py-1.5 ${
                            active
                              ? 'bg-accent/15 text-primary'
                              : 'text-primary hover:bg-hover'
                          }`}
                        >
                          {renderChoiceIcon?.(choice)}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium leading-5 md:text-xs md:leading-4">
                              {choice.name}
                            </div>
                            {choice.description && (
                              <div className="mt-0.5 line-clamp-2 text-xs leading-4 text-muted md:text-[11px]">
                                {choice.description}
                              </div>
                            )}
                          </div>
                          {active && <CheckIcon className="h-4 w-4 shrink-0 text-accent" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            {footer && (
              <div className="shrink-0 border-t border-border-subtle p-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-1.5">
                {footer}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
