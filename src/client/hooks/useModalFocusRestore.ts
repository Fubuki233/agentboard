/**
 * useModalFocusRestore.ts - Hands focus back to where it was when a modal closes.
 * While open, the terminal that had focus is blurred and disabled so it cannot
 * capture keys. On close it is re-enabled and refocused, unless something else
 * (such as a newly created session's pane) has taken focus meanwhile.
 * Only the element that actually had focus is touched, and only on the
 * open/close transitions, so a closed modal never moves focus between panes.
 */
import { useEffect, useRef } from 'react'

export const RESTORE_DELAY_MS = 300
const TERMINAL_INPUT_CLASS = 'xterm-helper-textarea'

interface FocusTarget {
  classList: { contains: (name: string) => boolean }
  isConnected: boolean
  focus: () => void
  blur: () => void
  setAttribute: (name: string, value: string) => void
  removeAttribute: (name: string) => void
}

interface FocusDocument {
  activeElement: unknown
  body: unknown
}

type Schedule = (run: () => void, ms: number) => () => void

const defaultSchedule: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

const isFocusTarget = (value: unknown): value is FocusTarget =>
  typeof value === 'object' && value !== null && 'focus' in value && 'classList' in value

export function createFocusRestorer(doc: FocusDocument, schedule: Schedule = defaultSchedule) {
  let previous: FocusTarget | null = null
  let cancelRestore: (() => void) | null = null

  return {
    opened() {
      cancelRestore?.()
      cancelRestore = null
      previous = isFocusTarget(doc.activeElement) ? doc.activeElement : null
      if (previous?.classList.contains(TERMINAL_INPUT_CLASS)) {
        previous.blur()
        previous.setAttribute('disabled', 'true')
      }
    },
    closed() {
      const target = previous
      previous = null
      if (!target) return
      if (target.classList.contains(TERMINAL_INPUT_CLASS)) target.removeAttribute('disabled')
      cancelRestore = schedule(() => {
        cancelRestore = null
        const current = doc.activeElement
        const unclaimed = current === null || current === undefined || current === doc.body
        if (unclaimed && target.isConnected) target.focus()
      }, RESTORE_DELAY_MS)
    },
  }
}

/** For modals that stay mounted and toggle `isOpen`; a modal that unmounts on close passes `true`. */
export function useModalFocusRestore(isOpen: boolean): void {
  const restorerRef = useRef<ReturnType<typeof createFocusRestorer> | null>(null)
  const openRef = useRef(false)

  useEffect(() => {
    if (typeof document === 'undefined' || isOpen === openRef.current) return
    restorerRef.current ??= createFocusRestorer(document)
    openRef.current = isOpen
    if (isOpen) restorerRef.current.opened()
    else restorerRef.current.closed()
  }, [isOpen])

  useEffect(() => () => {
    if (openRef.current) restorerRef.current?.closed()
  }, [])
}
