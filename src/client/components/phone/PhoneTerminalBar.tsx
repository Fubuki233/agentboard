/**
 * PhoneTerminalBar.tsx - Title bar of the full-screen terminal on phones: one tab for each
 * opened terminal, a new terminal, and the way back to the chat behind it.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { PlusIcon, TerminalIcon } from '@untitledui-icons/react/line'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import type { BoardColumn } from '../../lib/sessionBoard'
import StatusGlyph from '../StatusGlyph'

export interface PhoneTerminalTab {
  id: string
  name: string
  column: BoardColumn
}

export interface PhoneTerminalBarProps {
  menuButton: ReactNode
  tabs: PhoneTerminalTab[]
  activeId: string | null
  onSelectTab: (id: string) => void
  /** Takes the active tab's place while its terminal is being renamed. */
  renameInput?: ReactNode
  onNewTerminal: () => void
  /** Absent when no chat is behind the terminal. */
  onBackToChat?: () => void
  /** The terminal's own menu. */
  children?: ReactNode
}

const buttonClass = 'flex size-[44px] shrink-0 items-center justify-center rounded-full text-secondary active:bg-hover active:text-primary'

export default function PhoneTerminalBar({
  menuButton,
  tabs,
  activeId,
  onSelectTab,
  renameInput,
  onNewTerminal,
  onBackToChat,
  children,
}: PhoneTerminalBarProps) {
  const { t } = useAppTranslation()
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId])

  return (
    <header
      data-testid="phone-terminal-bar"
      className="flex h-[56px] w-full shrink-0 items-center border-b border-border-subtle bg-base px-[4px]"
    >
      {menuButton}
      <div role="tablist" aria-label={t('terminal.openTerminals')} className="mobile-scroll-x scrollbar-none flex min-w-0 flex-1 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeId
          if (active && renameInput) return <div key={tab.id} className="flex h-[44px] shrink-0 items-center px-[4px]">{renameInput}</div>
          return (
            <button
              key={tab.id}
              ref={active ? activeRef : undefined}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`phone-terminal-tab-${tab.id}`}
              onClick={() => onSelectTab(tab.id)}
              className="flex h-[44px] shrink-0 items-center"
            >
              <span
                className={`flex h-[34px] items-center gap-[6px] rounded-[8px] px-[8px] text-[13px] ${
                  active ? 'bg-surface font-medium text-primary' : 'text-secondary'
                }`}
              >
                <StatusGlyph column={tab.column} className="!h-[14px] !w-[14px]" />
                <span className="max-w-[128px] truncate">{tab.name}</span>
              </span>
            </button>
          )
        })}
      </div>
      <button type="button" onClick={onNewTerminal} aria-label={t('terminal.newTerminal')} data-testid="phone-terminal-new" className={buttonClass}>
        <PlusIcon width={20} height={20} />
      </button>
      {onBackToChat && (
        <button
          type="button"
          onClick={onBackToChat}
          aria-label={t('terminal.backToChat')}
          data-testid="phone-terminal-back"
          className="flex size-[44px] shrink-0 items-center justify-center text-primary"
        >
          <span className="flex size-[36px] items-center justify-center rounded-[8px] bg-hover">
            <TerminalIcon width={22} height={22} />
          </span>
        </button>
      )}
      {children}
    </header>
  )
}
