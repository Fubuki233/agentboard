/**
 * ExplorerRow.tsx - One 22px explorer row: indent guides, chevron, icon and name.
 * Rows drag their path into terminals (native dataTransfer) and, inside the
 * tree, move entries; files dragged in from the desktop are routed to the parent.
 */
import type { DragEvent, MouseEvent, ReactNode } from 'react'
import { ChevronRightIcon } from '@untitledui-icons/react/line'
import type { ManagedFileKind } from '@shared/types'
import { startPathDrag } from '../../lib/sessionDrag'
import { FileIcon } from './FileIcon'
import { INDENT, ROW_HEIGHT, type ExplorerItem } from './useExplorerTree'

const PADDING = 8

export function hasOsFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

/**
 * The drop effect for desktop files: copy when the source allows it, otherwise
 * whichever effect it does allow. An effect the source does not offer makes the
 * browser refuse the drop, and some file managers offer only move or link.
 */
export function osFileDropEffect(effectAllowed: DataTransfer['effectAllowed']): DataTransfer['dropEffect'] {
  const allowed = effectAllowed.toLowerCase()
  if (allowed === 'all' || allowed === 'uninitialized' || allowed === 'none' || allowed.includes('copy')) return 'copy'
  return allowed.includes('move') ? 'move' : 'link'
}

function IndentGuides({ level }: { level: number }) {
  return (
    <>
      {Array.from({ length: level }, (_, depth) => (
        <span
          key={depth}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-border"
          style={{ left: PADDING + depth * INDENT + 7 }}
        />
      ))}
    </>
  )
}

interface RowFrameProps {
  level: number
  kind: ManagedFileKind
  open: boolean
  name: string
  children: ReactNode
}

/** Shared layout for tree rows and the new-entry row. */
export function RowFrame({ level, kind, open, name, children }: RowFrameProps) {
  return (
    <>
      <IndentGuides level={level} />
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted">
        {kind === 'directory' && (
          <ChevronRightIcon width={14} height={14} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        )}
      </span>
      <FileIcon name={name} kind={kind} open={open} />
      {children}
    </>
  )
}

export function rowStyle(level: number) {
  return { height: ROW_HEIGHT, paddingLeft: PADDING + level * INDENT }
}

interface ExplorerRowProps {
  item: ExplorerItem
  selected: boolean
  dropTarget: boolean
  cut: boolean
  renameInput: ReactNode
  onOpenFile: (item: ExplorerItem) => void
  onContextMenu: (event: MouseEvent, item: ExplorerItem) => void
  onFileDragOver: (event: DragEvent, item: ExplorerItem) => void
  onFileDrop: (event: DragEvent, item: ExplorerItem) => void
}

export function ExplorerRow({
  item,
  selected,
  dropTarget,
  cut,
  renameInput,
  onOpenFile,
  onContextMenu,
  onFileDragOver,
  onFileDrop,
}: ExplorerRowProps) {
  const props = item.getProps()
  const entry = item.getItemData()
  const folder = item.isFolder()
  // A file row stands in for its folder as a drop target. Headless Tree's own
  // fallback refuses any folder that already contains the dragged entry.
  const dropProps = folder ? props : item.getParent()?.getProps() ?? props
  const open = folder && item.isExpanded()
  const tone = dropTarget
    ? 'bg-accent/15'
    : selected
      ? 'bg-hover group-focus-within:bg-accent/25'
      : 'hover:bg-hover'

  return (
    <div
      {...props}
      data-testid="file-tree-row"
      data-path={entry.path}
      title={entry.path}
      draggable={!renameInput}
      onDragStart={(event: DragEvent) => {
        props.onDragStart?.(event)
        // Terminals read the path; the tree itself moves the dragged entries.
        startPathDrag(event, entry.path)
        event.dataTransfer.effectAllowed = 'copyMove'
      }}
      onDragOver={(event: DragEvent) => {
        if (hasOsFiles(event)) {
          onFileDragOver(event, item)
          return
        }
        dropProps.onDragOver?.(event)
        if (item.getTree().getState().dnd?.draggedItems) event.dataTransfer.dropEffect = 'move'
      }}
      onDrop={(event: DragEvent) => {
        if (hasOsFiles(event)) onFileDrop(event, item)
        else dropProps.onDrop?.(event)
      }}
      onClick={(event: MouseEvent) => {
        props.onClick?.(event)
        if (!folder && !event.shiftKey && !event.ctrlKey && !event.metaKey) onOpenFile(item)
      }}
      onContextMenu={(event: MouseEvent) => onContextMenu(event, item)}
      onFocus={(event) => {
        // Keyboard shortcuts act on the tree's focused item; keep it in step with DOM focus.
        if (event.target === event.currentTarget && !item.isFocused()) item.setFocused()
      }}
      className={`relative flex cursor-pointer select-none items-center gap-1 pr-2 text-[13px] text-primary outline-none focus:outline focus:outline-1 focus:-outline-offset-1 focus:outline-accent/70 ${tone} ${
        cut ? 'opacity-50' : ''
      }`}
      style={rowStyle(item.getItemMeta().level)}
    >
      <RowFrame level={item.getItemMeta().level} kind={entry.kind} open={open} name={entry.name}>
        {renameInput ?? <span className="min-w-0 truncate">{entry.name}</span>}
      </RowFrame>
    </div>
  )
}
