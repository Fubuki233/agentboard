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

export const PATH_DRAG_TYPE = 'application/x-agentboard-path'

export function startPathDrag(event: DragEvent, path: string) {
  event.dataTransfer.setData(PATH_DRAG_TYPE, path)
  event.dataTransfer.effectAllowed = 'copy'
}

export function hasPathDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(PATH_DRAG_TYPE)
}

export function readPathDrag(event: DragEvent): string | null {
  return event.dataTransfer.getData(PATH_DRAG_TYPE) || null
}

/** POSIX-quotes a path when needed; the trailing space is ready for typing on. */
export function pathToTerminalInput(path: string): string {
  const safe = /^[\w@%+=:,./-]+$/.test(path)
  return `${safe ? path : `'${path.replace(/'/g, `'\\''`)}'`} `
}
