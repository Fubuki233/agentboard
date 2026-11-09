/**
 * completionHighlight.ts - Decides which open panes show that a session finished.
 */

export function newlyFinished(previous: ReadonlySet<string>, current: ReadonlySet<string>): string[] {
  return [...current].filter((id) => !previous.has(id))
}

/** A pane stays marked while the session it is showing has unread output. */
export function paneIsDone(activeSessionId: string | undefined, unread: ReadonlySet<string>): boolean {
  return activeSessionId !== undefined && unread.has(activeSessionId)
}

interface AnimatedElement {
  classList: { add: (name: string) => void; remove: (name: string) => void }
  offsetWidth: number
}

/** Plays a CSS animation from the start. The returned function cancels it. */
export function playPaneAnimation(element: AnimatedElement, className: string, ms: number): () => void {
  element.classList.remove(className)
  void element.offsetWidth // Forces a reflow so a repeat restarts the animation.
  element.classList.add(className)
  const timer = setTimeout(() => element.classList.remove(className), ms)
  return () => {
    clearTimeout(timer)
    element.classList.remove(className)
  }
}
