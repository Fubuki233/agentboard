// viewInput.ts - Tracks mouse input sent to a pane, per tmux window
// Wheel scrolling and clicks make an agent redraw its own transcript view
// without doing any work, so status inference must not read that as output.

// SGR (`ESC [ < b ; x ; y M|m`) and legacy X10 (`ESC [ M` + 3 bytes) reports
// eslint-disable-next-line no-control-regex -- mouse reports start with ESC
const MOUSE_REPORTS = /^(?:\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3})+$/

const lastViewInputAt = new Map<string, number>()

export function isMouseInput(data: string): boolean {
  return MOUSE_REPORTS.test(data)
}

export function noteViewInput(tmuxWindow: string, now = Date.now()): void {
  lastViewInputAt.set(tmuxWindow, now)
}

/** Windows that had mouse input within `maxAgeMs`; older entries are pruned. */
export function getRecentViewInput(maxAgeMs: number, now = Date.now()): Record<string, number> {
  const recent: Record<string, number> = {}
  for (const [tmuxWindow, at] of lastViewInputAt) {
    if (now - at < maxAgeMs) {
      recent[tmuxWindow] = at
    } else {
      lastViewInputAt.delete(tmuxWindow)
    }
  }
  return recent
}

export function clearViewInput(): void {
  lastViewInputAt.clear()
}
