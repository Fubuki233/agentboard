/**
 * tabScroll.ts - Keeps the active tab visible in an overflowing tab row.
 */

interface Span {
  left: number
  right: number
}

/** How far to scroll the row so the tab is fully visible; 0 when it already is. */
export function tabScrollDelta(row: Span, tab: Span): number {
  if (tab.left < row.left) return tab.left - row.left
  if (tab.right > row.right) return Math.min(tab.right - row.right, tab.left - row.left)
  return 0
}

/** Runs after the next paint, when a freshly added tab has been drawn. */
export function scrollActiveTabIntoView(groupElement: HTMLElement): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const row = groupElement.querySelector<HTMLElement>('.dv-tabs-container')
    const tab = row?.querySelector<HTMLElement>('.dv-tab.dv-active-tab')
    if (!row || !tab) return
    const delta = tabScrollDelta(row.getBoundingClientRect(), tab.getBoundingClientRect())
    if (delta !== 0) row.scrollLeft += delta
  }))
}
