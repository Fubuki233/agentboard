/**
 * touchScroll.ts — Conservative touch-to-terminal scroll conversion.
 *
 * tmux consumes discrete wheel events, so an unconstrained pixel-to-line
 * conversion can turn a small phone gesture into dozens of history lines.
 */

export const TOUCH_SCROLL_MAX_LINES_PER_MOVE = 2
export const TOUCH_SCROLL_MAX_LINES_PER_FRAME = 1
export const TOUCH_SCROLL_MIN_MOMENTUM_VELOCITY = 0.3
export const TOUCH_SCROLL_MAX_MOMENTUM_VELOCITY = 0.55
export const TOUCH_SCROLL_MOMENTUM_DECAY = 0.9

interface TouchScrollDelta {
  lines: number
  remainder: number
}

export function consumeTouchScrollDelta(
  accumulatedDelta: number,
  delta: number,
  lineHeightPx: number,
  maxLines = TOUCH_SCROLL_MAX_LINES_PER_MOVE,
): TouchScrollDelta {
  // A finger must travel slightly farther than one rendered row. This keeps
  // slow dragging continuous while avoiding the former high-sensitivity jump.
  const threshold = Math.max(18, lineHeightPx * 1.2)
  const total = accumulatedDelta + delta
  const rawLines = Math.trunc(total / threshold)

  if (rawLines === 0) {
    return { lines: 0, remainder: total }
  }

  const lines = Math.max(-maxLines, Math.min(maxLines, rawLines))
  // Drop whole-line overflow beyond the cap instead of carrying a large
  // backlog into later frames after the finger has already stopped moving.
  return {
    lines,
    remainder: total - rawLines * threshold,
  }
}

export function normalizeTouchMomentumVelocity(velocity: number): number {
  if (Math.abs(velocity) < TOUCH_SCROLL_MIN_MOMENTUM_VELOCITY) return 0
  return Math.max(
    -TOUCH_SCROLL_MAX_MOMENTUM_VELOCITY,
    Math.min(TOUCH_SCROLL_MAX_MOMENTUM_VELOCITY, velocity),
  )
}
