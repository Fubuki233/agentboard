/**
 * useDraggableDialog.ts - Lets a centred dialog be dragged by its header.
 * Drags start only from the header's empty space (never from its buttons or
 * fields), only on screens wide enough for a floating dialog, and stop with
 * enough of the header on screen to grab it again. A double-click re-centres.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'

export interface DragOffset {
  x: number
  y: number
}

export interface DialogRect {
  left: number
  top: number
  width: number
}

/** How much of the dialog must stay inside the viewport, in pixels. */
export const DRAG_KEEP_VISIBLE = 80
/** Narrower screens show the dialog full-screen, so it cannot move. */
export const DRAG_MIN_VIEWPORT = 640

const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]'

/**
 * The offset that moves the dialog by (dx, dy) from `start`, limited so its
 * header stays reachable: never above the viewport, and at least
 * DRAG_KEEP_VISIBLE pixels of its width inside the left and right edges.
 */
export function clampDragOffset(
  start: DragOffset,
  dx: number,
  dy: number,
  rect: DialogRect,
  viewport: { width: number; height: number }
): DragOffset {
  const keep = Math.min(DRAG_KEEP_VISIBLE, rect.width)
  const minDx = keep - rect.width - rect.left
  const maxDx = viewport.width - keep - rect.left
  const minDy = -rect.top
  const maxDy = viewport.height - DRAG_KEEP_VISIBLE / 2 - rect.top
  return {
    x: start.x + Math.min(Math.max(dx, minDx), Math.max(minDx, maxDx)),
    y: start.y + Math.min(Math.max(dy, minDy), Math.max(minDy, maxDy)),
  }
}

/** True when a pointer-down on `target` should start a drag rather than reach a control. */
export function isDragHandleTarget(target: EventTarget | null): boolean {
  const element = target as Element | null
  if (!element || typeof element.closest !== 'function') return false
  return element.closest(INTERACTIVE_SELECTOR) === null
}

interface DragState {
  pointerId: number
  startX: number
  startY: number
  origin: DragOffset
  rect: DialogRect
}

export function useDraggableDialog<T extends HTMLElement>() {
  const dialogRef = useRef<T>(null)
  const [offset, setOffset] = useState<DragOffset>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const dragRef = useRef<DragState | null>(null)

  const onPointerMove = useCallback((event: globalThis.PointerEvent) => {
    const drag = dragRef.current
    if (!drag || event.pointerId !== drag.pointerId) return
    event.preventDefault()
    setOffset(clampDragOffset(
      drag.origin,
      event.clientX - drag.startX,
      event.clientY - drag.startY,
      drag.rect,
      { width: window.innerWidth, height: window.innerHeight }
    ))
  }, [])

  const endDrag = useCallback((event: globalThis.PointerEvent) => {
    if (!dragRef.current || event.pointerId !== dragRef.current.pointerId) return
    dragRef.current = null
    setDragging(false)
  }, [])

  useEffect(() => {
    if (!dragging) return
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
    }
  }, [dragging, endDrag, onPointerMove])

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !isDragHandleTarget(event.target)) return
    if (window.innerWidth < DRAG_MIN_VIEWPORT) return
    const dialog = dialogRef.current
    if (!dialog) return
    const bounds = dialog.getBoundingClientRect()
    event.preventDefault()
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: offsetRef.current,
      rect: { left: bounds.left, top: bounds.top, width: bounds.width },
    }
    setDragging(true)
  }, [])

  const onDoubleClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!isDragHandleTarget(event.target)) return
    setOffset({ x: 0, y: 0 })
  }, [])

  const moved = offset.x !== 0 || offset.y !== 0
  const dialogStyle: CSSProperties | undefined = moved
    ? { transform: `translate(${offset.x}px, ${offset.y}px)` }
    : undefined

  return {
    dialogRef,
    dialogStyle,
    dragging,
    handleProps: { onPointerDown, onDoubleClick },
  }
}
