/**
 * TerminalPeek.tsx - Read-only snapshot of a session's screen, shown on board hover.
 * It polls captured text rather than attaching, so the real terminal never resizes.
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SendClientMessage, ServerMessage, Session } from '@shared/types'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import ProjectBadge from './ProjectBadge'

const PEEK_WIDTH = 560
const PEEK_HEIGHT = 380
const PEEK_REFRESH_MS = 1000
const PEEK_MARGIN = 10

/** Beside the card, flipped to whichever side fits, kept inside the window. */
export function placePeek(card: DOMRect, viewport: { width: number; height: number }) {
  const fitsRight = card.right + PEEK_MARGIN + PEEK_WIDTH <= viewport.width
  const left = fitsRight ? card.right + PEEK_MARGIN : Math.max(PEEK_MARGIN, card.left - PEEK_MARGIN - PEEK_WIDTH)
  const top = Math.max(PEEK_MARGIN, Math.min(card.top - 8, viewport.height - PEEK_HEIGHT - PEEK_MARGIN))
  return { left, top }
}

/** The bottom of the screen without its trailing blank lines. */
export function visibleLines(text: string, count = 22): string {
  const lines = text.split('\n')
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop()
  return lines.slice(-count).join('\n')
}

interface TerminalPeekProps {
  session: Session
  anchor: DOMRect
  sendMessage: SendClientMessage
  subscribe: (listener: (message: ServerMessage) => void) => () => void
  onOpen: (sessionId: string) => void
  onHoverChange: (hovering: boolean) => void
}

export default function TerminalPeek({ session, anchor, sendMessage, subscribe, onOpen, onHoverChange }: TerminalPeekProps) {
  const { t } = useAppTranslation()
  const [text, setText] = useState(session.activitySummary ?? '')

  useEffect(() => {
    const unsubscribe = subscribe((message) => {
      if (message.type === 'session-peek-result' && message.sessionId === session.id) setText(message.text)
    })
    const request = () => sendMessage({ type: 'session-peek', sessionId: session.id })
    request()
    const timer = window.setInterval(request, PEEK_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [session.id, sendMessage, subscribe])

  const project = getPathLeaf(session.projectPath)
  const position = placePeek(anchor, { width: window.innerWidth, height: window.innerHeight })

  return createPortal(
    <div
      role="button"
      tabIndex={0}
      data-testid="terminal-peek"
      onClick={() => onOpen(session.id)}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      className="fixed z-[60] flex cursor-pointer flex-col overflow-hidden rounded-xl border-[1.5px] border-accent bg-base shadow-2xl"
      style={{ ...position, width: PEEK_WIDTH, height: PEEK_HEIGHT }}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 px-3" style={{ background: 'var(--tab-bar-focus)' }}>
        <span className="min-w-0 truncate text-sm font-medium text-primary">{getSessionDisplayName(session)}</span>
        {project && <ProjectBadge name={project} className="shrink-0" />}
      </header>
      <pre className="min-h-0 flex-1 overflow-hidden whitespace-pre px-3 py-2 font-mono text-xs leading-[18px] text-primary" data-testid="terminal-peek-text">
        {visibleLines(text)}
      </pre>
      <footer className="flex h-8 shrink-0 items-center px-3 text-xs font-medium text-accent" style={{ background: 'var(--tab-bar)' }}>
        {t('workspace.peekHint')}
      </footer>
    </div>,
    document.body
  )
}
