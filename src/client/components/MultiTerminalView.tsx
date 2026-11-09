/**
 * MultiTerminalView.tsx - Fixed grid of terminals the user fills by dragging.
 * Panes keep a stable DOM order and move via CSS, so a swap never reconnects.
 */
import { useEffect, useMemo, useState, type DragEvent } from 'react'
import type { Session } from '@shared/types'
import { GRID_LAYOUTS, useWorkspaceStore } from '../stores/workspaceStore'
import { SESSION_DRAG_TYPE, hasSessionDrag, readSessionDrag } from '../lib/sessionDrag'
import { useAppTranslation } from '../i18n/useAppTranslation'
import TerminalPane from './TerminalPane'

interface MultiTerminalViewProps {
  sessions: Session[]
  selectedSessionId: string | null
  onExpand: (sessionId: string) => void
}

export default function MultiTerminalView({ sessions, selectedSessionId, onExpand }: MultiTerminalViewProps) {
  const { t } = useAppTranslation()
  const layout = useWorkspaceStore((state) => state.layout)
  const slots = useWorkspaceStore((state) => state.slots)
  const placeSession = useWorkspaceStore((state) => state.placeSession)
  const removeSession = useWorkspaceStore((state) => state.removeSession)
  const [isDragging, setIsDragging] = useState(false)
  const [overSlot, setOverSlot] = useState<number | null>(null)
  const { columns, rows } = GRID_LAYOUTS[layout]

  // xterm's canvas swallows drag events, so cover the grid while one is active.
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
      setOverSlot(null)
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
  const placed = slots
    .map((id, slot) => ({ session: id ? sessionsById.get(id) : undefined, slot }))
    .filter((entry): entry is { session: Session; slot: number } => Boolean(entry.session))
    .sort((a, b) => a.session.id.localeCompare(b.session.id))
  const emptySlots = slots.flatMap((id, slot) => (id && sessionsById.has(id) ? [] : [slot]))

  const position = (slot: number) => ({
    gridColumn: (slot % columns) + 1,
    gridRow: Math.floor(slot / columns) + 1,
  })

  const dropProps = (slot: number) => ({
    onDragOver: (event: DragEvent) => {
      if (!hasSessionDrag(event)) return
      event.preventDefault()
      setOverSlot(slot)
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault()
      const sessionId = readSessionDrag(event)
      if (sessionId) placeSession(sessionId, slot)
    },
  })

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-base" data-testid="multi-terminal-view">
      <div
        className="grid min-h-0 flex-1 gap-2.5 p-3"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
      >
        {placed.map(({ session, slot }) => (
          <div key={session.id} className="relative min-h-0 min-w-0" style={position(slot)} data-slot={slot} {...dropProps(slot)}>
            <TerminalPane session={session} isSelected={session.id === selectedSessionId} onRemove={removeSession} onExpand={onExpand} />
            {isDragging && (
              <div className={`absolute inset-0 z-20 rounded-[10px] ${overSlot === slot ? 'border-2 border-accent bg-accent/10' : ''}`} />
            )}
          </div>
        ))}
        {emptySlots.map((slot) => (
          <div
            key={`empty-${slot}`}
            data-testid="terminal-slot-empty"
            data-slot={slot}
            style={position(slot)}
            {...dropProps(slot)}
            className={`flex min-h-0 min-w-0 flex-col items-center justify-center gap-1 rounded-[10px] border-[1.5px] border-dashed text-center ${
              overSlot === slot ? 'border-accent bg-accent/10' : 'border-border'
            }`}
          >
            <span className={`text-sm font-medium ${overSlot === slot ? 'text-accent' : 'text-muted'}`}>
              {overSlot === slot ? t('workspace.dropHere') : t('workspace.dragIn')}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
