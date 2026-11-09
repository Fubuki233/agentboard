/**
 * MultiTerminalView.tsx - Terminals auto-tiled to fill the view, whatever their count.
 * Dropping on a pane's edge inserts beside it; the center swaps or replaces.
 * Panes keep a stable DOM order and move via CSS, so rearranging never reconnects.
 */
import { useEffect, useMemo, useState, type DragEvent } from 'react'
import type { Session } from '@shared/types'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { SESSION_DRAG_TYPE, hasSessionDrag, readSessionDrag } from '../lib/sessionDrag'
import { computeTileLayout, getDropZone, type DropZone } from '../lib/tiling'
import { useAppTranslation } from '../i18n/useAppTranslation'
import TerminalPane from './TerminalPane'

const PREVIEW: Record<DropZone, string> = {
  left: 'inset-y-0 left-0 w-1/2',
  right: 'inset-y-0 right-0 w-1/2',
  top: 'inset-x-0 top-0 h-1/2',
  bottom: 'inset-x-0 bottom-0 h-1/2',
  center: 'inset-0',
}

interface MultiTerminalViewProps {
  sessions: Session[]
  selectedSessionId: string | null
  systemUser: string
}

export default function MultiTerminalView({ sessions, selectedSessionId, systemUser }: MultiTerminalViewProps) {
  const { t } = useAppTranslation()
  const panes = useWorkspaceStore((state) => state.panes)
  const addSession = useWorkspaceStore((state) => state.addSession)
  const insertSession = useWorkspaceStore((state) => state.insertSession)
  const replaceSession = useWorkspaceStore((state) => state.replaceSession)
  const removeSession = useWorkspaceStore((state) => state.removeSession)
  const maximizedPane = useWorkspaceStore((state) => state.maximizedPane)
  const toggleMaximizedPane = useWorkspaceStore((state) => state.toggleMaximizedPane)
  const [isDragging, setIsDragging] = useState(false)
  const [preview, setPreview] = useState<{ id: string; zone: DropZone } | null>(null)
  const [overEmpty, setOverEmpty] = useState(false)

  // xterm's canvas swallows drag events, so cover the panes while one is active.
  useEffect(() => {
    let timer: number | undefined
    const start = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer?.types.includes(SESSION_DRAG_TYPE)) return
      // Deferred: changing the DOM inside dragstart can cancel the drag in Chrome.
      timer = window.setTimeout(() => setIsDragging(true), 0)
    }
    const end = () => {
      window.clearTimeout(timer)
      setIsDragging(false)
      setPreview(null)
      setOverEmpty(false)
    }
    document.addEventListener('dragstart', start)
    document.addEventListener('dragend', end)
    document.addEventListener('drop', end)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('dragstart', start)
      document.removeEventListener('dragend', end)
      document.removeEventListener('drop', end)
    }
  }, [])

  const sessionsById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions])
  const visible = panes.flatMap((id) => {
    const session = sessionsById.get(id)
    return session ? [session] : []
  })
  const layout = computeTileLayout(visible.length)
  const stableOrder = visible
    .map((session, index) => ({ session, tile: layout.tiles[index] }))
    .sort((a, b) => a.session.id.localeCompare(b.session.id))

  const zoneOf = (event: DragEvent): DropZone => {
    const box = event.currentTarget.getBoundingClientRect()
    return getDropZone((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height)
  }

  const paneDropProps = (targetId: string) => ({
    onDragOver: (event: DragEvent) => {
      if (!hasSessionDrag(event)) return
      event.preventDefault()
      const zone = zoneOf(event)
      setPreview((current) => (current?.id === targetId && current.zone === zone ? current : { id: targetId, zone }))
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault()
      const sessionId = readSessionDrag(event)
      if (!sessionId) return
      const zone = zoneOf(event)
      if (zone === 'center') replaceSession(sessionId, targetId)
      else insertSession(sessionId, targetId, zone === 'left' || zone === 'top' ? 'before' : 'after')
    },
  })

  if (visible.length === 0) {
    return (
      <div
        data-testid="terminal-grid-empty"
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-base p-3"
        onDragOver={(event) => {
          if (!hasSessionDrag(event)) return
          event.preventDefault()
          setOverEmpty(true)
        }}
        onDrop={(event) => {
          event.preventDefault()
          const sessionId = readSessionDrag(event)
          if (sessionId) addSession(sessionId)
        }}
      >
        <div className={`flex h-full w-full items-center justify-center rounded-[10px] border-[1.5px] border-dashed text-sm ${overEmpty ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted'}`}>
          {overEmpty ? t('workspace.dropHere') : t('workspace.dragIn')}
        </div>
      </div>
    )
  }

  return (
    <div
      data-testid="multi-terminal-view"
      className="relative grid min-h-0 min-w-0 flex-1 gap-2.5 bg-base p-3"
      style={{
        gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
      }}
    >
      {stableOrder.map(({ session, tile }) => (
        <div
          key={session.id}
          className="relative min-h-0 min-w-0"
          data-testid="terminal-tile"
          data-session-id={session.id}
          // A maximized pane floats over the grid, so the others keep their size.
          style={
            session.id === maximizedPane
              ? { position: 'absolute', inset: 12, zIndex: 10 }
              : {
                  gridColumn: `${tile.column} / span ${tile.columnSpan}`,
                  gridRow: `${tile.row} / span ${tile.rowSpan}`,
                }
          }
          {...paneDropProps(session.id)}
        >
          <TerminalPane
            session={session}
            isSelected={session.id === selectedSessionId}
            onRemove={removeSession}
            systemUser={systemUser}
            isMaximized={session.id === maximizedPane}
            onToggleMaximize={toggleMaximizedPane}
          />
          {isDragging && (
            <div className="absolute inset-0 z-20">
              {preview?.id === session.id && (
                <div
                  data-testid="drop-preview"
                  data-zone={preview.zone}
                  className={`pointer-events-none absolute rounded-[10px] border-2 border-accent bg-accent/20 ${PREVIEW[preview.zone]}`}
                />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
