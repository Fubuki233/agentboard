/**
 * ExplorerRow.tsx - One explorer row: indent guides, chevron, icon and name.
 * Rows drag their path into terminals (native dataTransfer) and, inside the
 * tree, move entries; files dragged in from the desktop are routed to the parent.
 */
import type { DragEvent, MouseEvent, ReactNode } from 'react'
import { ChevronRightIcon } from '@untitledui-icons/react/line'
import type { ManagedFileKind } from '@shared/types'
import { startPathDrag } from '../../lib/sessionDrag'
import { hasOsFiles, osFileDropEffect } from '../../lib/uploadEntries'
import { FileIcon } from './FileIcon'
import { INDENT, TOUCH_ROW_HEIGHT, type ExplorerItem } from './useExplorerTree'

export { hasOsFiles, osFileDropEffect }

/** Fingers get wider steps along with the taller rows. */
const steps = (height: number) => (height === TOUCH_ROW_HEIGHT ? { padding: 10, indent: 14 } : { padding: 8, indent: INDENT })

function IndentGuides({ level, height }: { level: number; height: number }) {
  const { padding, indent } = steps(height)
  return (
    <>
      {Array.from({ length: level }, (_, depth) => (
        <span
          key={depth}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-border"
          style={{ left: padding + depth * indent + 7 }}
        />
      ))}
    </>
  )
}

interface RowFrameProps {
  level: number
  height: number
  kind: ManagedFileKind
  open: boolean
  name: string
  children: ReactNode
}

/** Shared layout for tree rows and the new-entry row. */
export function RowFrame({ level, height, kind, open, name, children }: RowFrameProps) {
  return (
    <>
      <IndentGuides level={level} height={height} />
      <span className="flex size-[14px] shrink-0 items-center justify-center text-muted">
        {kind === 'directory' && (
          <ChevronRightIcon width={13} height={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        )}
      </span>
      <FileIcon name={name} kind={kind} open={open} />
      {children}
    </>
  )
}

export function rowStyle(level: number, height: number) {
  const { padding, indent } = steps(height)
  return { height, paddingLeft: padding + level * indent }
}

interface ExplorerRowProps {
  item: ExplorerItem
  height: number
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
  height,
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
    ? 'bg-accent/15 text-primary'
    : selected
      ? 'bg-hover text-primary'
      : 'text-secondary hover:bg-hover hover:text-primary'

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
      className={`relative flex cursor-pointer select-none items-center gap-[6px] pr-[8px] text-[14px] outline-none focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent/70 md:text-[13px] ${tone} ${
        cut ? 'opacity-50' : ''
      }`}
      style={rowStyle(item.getItemMeta().level, height)}
    >
      <RowFrame level={item.getItemMeta().level} height={height} kind={entry.kind} open={open} name={entry.name}>
        {renameInput ?? <span className="min-w-0 truncate">{entry.name}</span>}
      </RowFrame>
    </div>
  )
}
