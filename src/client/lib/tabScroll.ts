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

// A new tab's label is drawn by React after Dockview adds it, so its width
// (and the row's) settles a little later. Keep it in view while that happens,
// then stop so the row never fights a scroll the user makes.
const SETTLE_MS = 1000

/** Scrolls the group's tab row so its active tab is in view, now and as it settles. */
export function scrollActiveTabIntoView(groupElement: HTMLElement): void {
  const row = groupElement.querySelector<HTMLElement>('.dv-tabs-container')
  if (!row) return
  const reveal = () => {
    const tab = row.querySelector<HTMLElement>('.dv-tab.dv-active-tab')
    if (!tab) return
    const delta = tabScrollDelta(row.getBoundingClientRect(), tab.getBoundingClientRect())
    if (delta !== 0) row.scrollLeft += delta
  }
  requestAnimationFrame(reveal)
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(reveal)
  observer.observe(row)
  for (const tab of row.querySelectorAll('.dv-tab')) observer.observe(tab)
  window.setTimeout(() => observer.disconnect(), SETTLE_MS)
}
