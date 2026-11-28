/**
 * ExplorerContextMenu.tsx - Right-click menu for the explorer, kept inside the viewport.
 * Arrow keys move between items; Escape, a click outside or scrolling closes it.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

export interface MenuAction {
  label: string
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  onSelect: () => void
}

export type MenuEntry = MenuAction | 'separator'

interface ExplorerContextMenuProps {
  x: number
  y: number
  entries: MenuEntry[]
  onClose: () => void
}

export function ExplorerContextMenu({ x, y, entries, onClose }: ExplorerContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const { width, height } = menu.getBoundingClientRect()
    setPosition({
      left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    })
    // The menu takes focus so arrow keys work; no item is highlighted until one is chosen.
    menu.focus()
  }, [x, y])

  useEffect(() => {
    const closeOutside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose()
    }
    const close = () => onClose()
    document.addEventListener('mousedown', closeOutside)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', closeOutside)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', close, true)
    }
  }, [onClose])

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      onClose()
      return
    }
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (!buttons.length) return
    const focused = buttons.indexOf(document.activeElement as HTMLButtonElement)
    // Nothing chosen yet: ArrowUp starts from the bottom, ArrowDown from the top.
    const index = focused < 0 && event.key === 'ArrowUp' ? 0 : focused
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length
      : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? buttons.length - 1
            : -1
    if (next < 0) return
    event.preventDefault()
    buttons[next]!.focus()
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      data-testid="file-tree-menu"
      className="fixed z-[70] min-w-[200px] rounded-md border border-border bg-elevated py-1 shadow-lg outline-none"
      style={position}
      onKeyDown={moveFocus}
      onContextMenu={(event) => event.preventDefault()}
    >
      {entries.map((entry, index) =>
        entry === 'separator' ? (
          <div key={`separator-${index}`} role="separator" className="my-1 h-px bg-border" />
        ) : (
          <button
            key={entry.label}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={`flex w-full items-center gap-6 px-3 py-1 text-left text-xs outline-none disabled:cursor-default disabled:opacity-40 enabled:hover:bg-hover enabled:focus:bg-hover ${
              entry.danger ? 'text-danger' : 'text-primary'
            }`}
            onClick={() => {
              onClose()
              entry.onSelect()
            }}
          >
            <span className="flex-1">{entry.label}</span>
            {entry.shortcut && <span className="text-muted">{entry.shortcut}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  )
}
