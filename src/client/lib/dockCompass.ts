/**
 * dockCompass.ts - Aim-at-a-cell drop compass for Dockview's free core.
 * A cross of cells shows over the hovered pane and only those cells accept a
 * drop; the pane's own preview overlay then shows where it would land.
 */
import type { Position, PositionResolver, PositionResolverArgs, PositionResolverResult } from 'dockview-react'

export const COMPASS_CELL = 40
export const COMPASS_GAP = 4
const COMPASS_PADDING = 12

const OFFSETS: Record<Position, [number, number]> = {
  center: [0, 0],
  top: [0, -1],
  bottom: [0, 1],
  left: [-1, 0],
  right: [1, 0],
}
const POSITIONS = Object.keys(OFFSETS) as Position[]

/** The compass cell under a point in a pane, measured from the pane's corner. */
export function compassCellAt(x: number, y: number, width: number, height: number): Position | null {
  const pitch = COMPASS_CELL + COMPASS_GAP
  const reach = COMPASS_CELL / 2 + COMPASS_GAP / 2
  for (const position of POSITIONS) {
    const [dx, dy] = OFFSETS[position]
    if (Math.abs(x - (width / 2 + dx * pitch)) <= reach && Math.abs(y - (height / 2 + dy * pitch)) <= reach) {
      return position
    }
  }
  return null
}

const CONTENT_SELECTOR = '.dv-content-container'
const TAB_STRIP_SELECTOR = '.dv-tabs-and-actions-container'
/** The top edge zone starts below the tabs, since a drop on them only adds a tab. */
const TAB_STRIP_HEIGHT = 34

/** Files dragged in from the desktop upload where they land; they never dock. */
export function isDesktopFileDrag(event: Event): boolean {
  return 'dataTransfer' in event && (event as DragEvent).dataTransfer?.types.includes('Files') === true
}

/** The first box matching `selector` in `layout` that contains the pointer. */
function boxUnderPointer(layout: HTMLElement, selector: string, event: DragEvent | PointerEvent) {
  return Array.from(layout.querySelectorAll<HTMLElement>(selector))
    .map((element) => element.getBoundingClientRect())
    .find(
      (box) =>
        box.width > 0 &&
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom
    )
}

class CompassWidget {
  readonly element = document.createElement('div')
  private readonly cells = new Map<Position, HTMLElement>()

  constructor() {
    this.element.className = 'ab-compass'
    this.element.dataset.testid = 'dock-compass'
    const size = COMPASS_CELL * 3 + COMPASS_GAP * 2 + COMPASS_PADDING * 2
    this.element.style.width = `${size}px`
    this.element.style.height = `${size}px`
    for (const position of POSITIONS) {
      const [dx, dy] = OFFSETS[position]
      const cell = document.createElement('div')
      cell.className = 'ab-compass-cell'
      cell.dataset.position = position
      cell.style.left = `${COMPASS_PADDING + (dx + 1) * (COMPASS_CELL + COMPASS_GAP)}px`
      cell.style.top = `${COMPASS_PADDING + (dy + 1) * (COMPASS_CELL + COMPASS_GAP)}px`
      cell.style.width = cell.style.height = `${COMPASS_CELL}px`
      this.element.appendChild(cell)
      this.cells.set(position, cell)
    }
  }

  setActive(active: Position | null) {
    this.cells.forEach((cell, position) => cell.classList.toggle('active', position === active))
  }
}

/** How close to the whole layout's edge a drop makes a full column or row. */
export const LAYOUT_EDGE = 48

/** The layout edge under a point, for drops that span the whole layout. */
export function layoutEdgeAt(x: number, y: number, width: number, height: number, topInset = 0): Position | null {
  if (x <= LAYOUT_EDGE) return 'left'
  if (x >= width - LAYOUT_EDGE) return 'right'
  if (y <= LAYOUT_EDGE + topInset) return 'top'
  if (y >= height - LAYOUT_EDGE) return 'bottom'
  return null
}

export interface DockCompass {
  resolver: PositionResolver
  /** Whether the latest resolved drop targets the whole layout's edge. */
  isLayoutEdgeDrop: () => boolean
  /** Follows drags over `layout`; returns the function that stops it. */
  attach: (layout: HTMLElement) => () => void
}

export function createDockCompass(): DockCompass {
  const widget = new CompassWidget()
  let layoutElement: HTMLElement | null = null
  let lastDropWasEdge = false

  const edgePreview = document.createElement('div')
  edgePreview.className = 'ab-edge-preview'
  edgePreview.dataset.testid = 'dock-edge-preview'

  const edgeUnderPointer = (event: DragEvent | PointerEvent): Position | null => {
    const box = layoutElement?.getBoundingClientRect()
    return box ? layoutEdgeAt(event.clientX - box.left, event.clientY - box.top, box.width, box.height, TAB_STRIP_HEIGHT) : null
  }

  // Dockview draws no preview for whole-layout drops made through a pane.
  const showEdgePreview = (edge: Position | null) => {
    if (!edge || !layoutElement) return edgePreview.remove()
    edgePreview.dataset.edge = edge
    if (edgePreview.parentElement !== layoutElement) layoutElement.appendChild(edgePreview)
  }

  const overTabStrip = (event: DragEvent | PointerEvent) =>
    layoutElement !== null && boxUnderPointer(layoutElement, TAB_STRIP_SELECTOR, event) !== undefined

  const hide = () => {
    widget.setActive(null)
    widget.element.remove()
    edgePreview.remove()
  }

  const resolver: PositionResolver = {
    resolve: (args: PositionResolverArgs): PositionResolverResult | null => {
      // Tabs win over every edge; declining lets Dockview's tab strip take the drop.
      if (isDesktopFileDrag(args.event) || overTabStrip(args.event)) {
        lastDropWasEdge = false
        hide()
        return null
      }
      // Dockview asks with the whole layout's size for its root drop target.
      const layout = layoutElement?.getBoundingClientRect()
      if (layout && Math.abs(args.width - layout.width) < 1 && Math.abs(args.height - layout.height) < 1) {
        const edge = layoutEdgeAt(args.x, args.y, args.width, args.height, TAB_STRIP_HEIGHT)
        lastDropWasEdge = edge !== null
        showEdgePreview(edge)
        return edge && args.zones.has(edge) ? { position: edge } : null
      }
      const position = compassCellAt(args.x, args.y, args.width, args.height)
      widget.setActive(position)
      const edge = position ? null : edgeUnderPointer(args.event)
      lastDropWasEdge = edge !== null
      showEdgePreview(edge)
      if (edge) return { position: edge, edge: true }
      return position && args.zones.has(position) ? { position } : null
    },
  }

  const attach = (layout: HTMLElement) => {
    layoutElement = layout
    // Always-rendered panels live in an overlay above the grid, so the drag's
    // target is not inside its pane; find the pane from the pointer instead.
    const follow = (event: DragEvent) => {
      if (isDesktopFileDrag(event) || overTabStrip(event)) {
        lastDropWasEdge = false
        return hide()
      }
      const content = boxUnderPointer(layout, CONTENT_SELECTOR, event)
      if (!content) return hide()
      const host = layout.getBoundingClientRect()
      widget.element.style.left = `${content.left + content.width / 2 - host.left}px`
      widget.element.style.top = `${content.top + content.height / 2 - host.top}px`
      if (widget.element.parentElement !== layout) layout.appendChild(widget.element)
    }
    const leave = (event: DragEvent) => {
      // relatedTarget is unreliable across Dockview's overlay layers.
      const box = layout.getBoundingClientRect()
      const inside =
        event.clientX > box.left && event.clientX < box.right && event.clientY > box.top && event.clientY < box.bottom
      if (!inside) hide()
    }
    layout.addEventListener('dragover', follow, true)
    layout.addEventListener('dragleave', leave, true)
    document.addEventListener('dragend', hide, true)
    document.addEventListener('drop', hide, true)
    return () => {
      layout.removeEventListener('dragover', follow, true)
      layout.removeEventListener('dragleave', leave, true)
      document.removeEventListener('dragend', hide, true)
      document.removeEventListener('drop', hide, true)
      hide()
      layoutElement = null
    }
  }

  return { resolver, attach, isLayoutEdgeDrop: () => lastDropWasEdge }
}
