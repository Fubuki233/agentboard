/**
 * TerminalPeek.tsx - Read-only snapshot of a session's screen, shown on board hover.
 * It renders polled tmux output with its colors and scrollback in a read-only xterm.
 * Attaching a real client here would resize the session everyone else is using.
 */
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { SendClientMessage, ServerMessage, Session } from '@shared/types'
import { terminalThemes, useThemeStore } from '../stores/themeStore'
import { getFontFamily, useSettingsStore } from '../stores/settingsStore'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import ProjectBadge from './ProjectBadge'

const PEEK_WIDTH = 560
const PEEK_HEIGHT = 380
const PEEK_REFRESH_MS = 1000
const PEEK_MARGIN = 10
const PEEK_FONT_SIZE = 12
const PEEK_SCROLLBACK = 1000
/** Clears the screen and scrollback, then homes the cursor. */
const PEEK_RESET = '\x1b[2J\x1b[3J\x1b[H'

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
  const screenRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const pendingRef = useRef<string | null>(null)
  const knownHashRef = useRef<string | undefined>(undefined)
  const themeName = useThemeStore((state) => state.theme)
  const fontOption = useSettingsStore((state) => state.fontOption)
  const customFontFamily = useSettingsStore((state) => state.customFontFamily)
  useEffect(() => {
    if (!screenRef.current) return
    const theme = terminalThemes[themeName]
    const terminal = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: 'none',
      scrollback: PEEK_SCROLLBACK,
      fontSize: PEEK_FONT_SIZE,
      fontFamily: getFontFamily(fontOption, customFontFamily),
      theme: { ...theme, cursor: theme.background },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(screenRef.current)
    fit.fit()
    terminalRef.current = terminal
    return () => {
      terminalRef.current = null
      terminal.dispose()
    }
  }, [themeName, fontOption, customFontFamily])

  useEffect(() => {
    // Someone reading the history keeps their place until they return to the bottom.
    const flush = () => {
      const terminal = terminalRef.current
      if (!terminal || pendingRef.current === null) return
      const { viewportY, baseY } = terminal.buffer.active
      if (viewportY < baseY) return
      terminal.write(PEEK_RESET + visibleLines(pendingRef.current, PEEK_SCROLLBACK))
      pendingRef.current = null
    }
    const unsubscribe = subscribe((message) => {
      if (message.type !== 'session-peek-result' || message.sessionId !== session.id) return
      knownHashRef.current = message.hash
      pendingRef.current = message.text
      flush()
    })
    const request = () => {
      flush()
      sendMessage({ type: 'session-peek', sessionId: session.id, knownHash: knownHashRef.current })
    }
    knownHashRef.current = undefined
    request()
    const timer = window.setInterval(request, PEEK_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [session.id, sendMessage, subscribe])

  const project = getPathLeaf(session.projectPath)
  const position = placePeek(anchor, { width: window.innerWidth, height: window.innerHeight })
  const background = terminalThemes[themeName].background

  return createPortal(
    <div
      role="button"
      tabIndex={0}
      data-testid="terminal-peek"
      onClick={() => {
        if (!terminalRef.current?.hasSelection()) onOpen(session.id)
      }}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      className="fixed z-[60] flex cursor-pointer flex-col overflow-hidden rounded-xl border-[1.5px] border-accent bg-base shadow-2xl"
      style={{ ...position, width: PEEK_WIDTH, height: PEEK_HEIGHT }}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 px-3" style={{ background: 'var(--tab-bar-focus)' }}>
        <span className="min-w-0 truncate text-sm font-medium text-primary">{getSessionDisplayName(session)}</span>
        {project && <ProjectBadge name={project} className="shrink-0" />}
      </header>
      <div className="min-h-0 flex-1 px-2 py-1" style={{ backgroundColor: background }}>
        <div ref={screenRef} className="h-full w-full" data-testid="terminal-peek-text" />
      </div>
      <footer className="flex h-8 shrink-0 items-center px-3 text-xs font-medium text-accent" style={{ background: 'var(--tab-bar)' }}>
        {t('workspace.peekHint')}
      </footer>
    </div>,
    document.body
  )
}
