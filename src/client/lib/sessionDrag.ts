/**
 * sessionDrag.ts - Native drag payload for placing sessions on the terminal grid.
 * Native drag is used because the sidebar's dnd-kit context cannot span views.
 */
import type { DragEvent } from 'react'

export const SESSION_DRAG_TYPE = 'application/x-agentboard-session'

export function startSessionDrag(event: DragEvent, sessionId: string) {
  event.dataTransfer.setData(SESSION_DRAG_TYPE, sessionId)
  event.dataTransfer.effectAllowed = 'move'
}

export function hasSessionDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(SESSION_DRAG_TYPE)
}

export function readSessionDrag(event: DragEvent): string | null {
  return event.dataTransfer.getData(SESSION_DRAG_TYPE) || null
}
