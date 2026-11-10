/**
 * focusTrace.ts - Diagnostics for terminal focus or session selection moving
 * without the user asking. When a terminal gains focus and the latest pointer
 * or key input was not in that terminal (or was too long ago), it logs a
 * warning with the caller stack; same for selection changes with no input.
 */
import { clientLog } from '../utils/clientLog'
import { useSessionStore } from '../stores/sessionStore'

export const GESTURE_WINDOW_MS = 1500
const STACK_FRAMES = 14

interface Gesture {
  at: number
  /** Session of the terminal pane the input landed in; null outside panes. */
  pane: string | null
}

export function paneOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  return target.closest<HTMLElement>('[data-testid="terminal-pane"]')?.dataset.sessionId ?? null
}

/** Focus is asked for when the latest input was recent and either outside panes or in this pane. */
export function focusWasAskedFor(to: string, gesture: Gesture, now: number): boolean {
  if (now - gesture.at > GESTURE_WINDOW_MS) return false
  return gesture.pane === null || gesture.pane === to
}

const callerStack = () =>
  (new Error().stack ?? '')
    .split('\n')
    .slice(2, 2 + STACK_FRAMES)
    .map((line) => line.trim())
    .join(' | ')

export function installFocusTrace(): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || typeof document === 'undefined') {
    return () => {}
  }
  let gesture: Gesture = { at: Number.NEGATIVE_INFINITY, pane: null }
  const onGesture = (event: Event) => {
    gesture = { at: performance.now(), pane: paneOf(event.target) }
  }
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.classList.contains('xterm-helper-textarea')) return
    const to = paneOf(target)
    const now = performance.now()
    if (!to || focusWasAskedFor(to, gesture, now)) return
    clientLog('terminal_focus_unprompted', {
      to,
      from: paneOf(event.relatedTarget),
      selected: useSessionStore.getState().selectedSessionId,
      msSinceInput: Number.isFinite(gesture.at) ? Math.round(now - gesture.at) : null,
      inputPane: gesture.pane,
      visibility: document.visibilityState,
      stack: callerStack(),
    }, 'warn')
  }
  window.addEventListener('pointerdown', onGesture, true)
  window.addEventListener('keydown', onGesture, true)
  document.addEventListener('focusin', onFocusIn, true)
  const unsubscribe = useSessionStore.subscribe((state, previous) => {
    if (state.selectedSessionId === previous.selectedSessionId) return
    if (performance.now() - gesture.at <= GESTURE_WINDOW_MS) return
    clientLog('session_selection_unprompted', {
      from: previous.selectedSessionId,
      to: state.selectedSessionId,
      stack: callerStack(),
    }, 'warn')
  })
  return () => {
    window.removeEventListener('pointerdown', onGesture, true)
    window.removeEventListener('keydown', onGesture, true)
    document.removeEventListener('focusin', onFocusIn, true)
    unsubscribe()
  }
}
