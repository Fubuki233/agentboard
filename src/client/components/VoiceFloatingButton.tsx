/**
 * VoiceFloatingButton.tsx - Microphone that floats at the right end of the agent's input line.
 *
 * Agents (Claude Code, Codex, Gemini) park the terminal cursor in their input box while waiting, so the
 * button follows the cursor's row and sits against the right edge of the terminal, where that row is
 * empty. Render it as a sibling of the terminal container inside the same positioned parent.
 * Clicking it leaves the terminal focus where it was, and sending the message (Enter) ends dictation.
 */
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { Terminal } from '@xterm/xterm'
import { Microphone01Icon } from '@untitledui-icons/react/line'
import { useVoiceInput } from '../hooks/useVoiceInput'
import { isSubmitKey } from '../lib/dictation'
import { useAppTranslation } from '../i18n/useAppTranslation'

export const VOICE_BUTTON_SIZE = 22
const EDGE_GAP = 2

export interface Rect {
  top: number
  left: number
  right: number
  height: number
}

/** Where the button goes, relative to the parent: vertically centred on the cursor's row, flush right. */
export function voiceButtonPosition(input: {
  screen: Rect
  parent: Pick<Rect, 'top' | 'left'>
  rows: number
  cursorRow: number
  size?: number
}): { top: number; left: number } {
  const size = input.size ?? VOICE_BUTTON_SIZE
  const rows = Math.max(1, input.rows)
  const cellHeight = input.screen.height / rows
  const row = Math.min(rows - 1, Math.max(0, input.cursorRow))
  return {
    top: Math.round(input.screen.top - input.parent.top + row * cellHeight + (cellHeight - size) / 2),
    left: Math.round(input.screen.right - input.parent.left - size - EDGE_GAP),
  }
}

/** The cursor's row within the visible viewport (clamped to it when the user has scrolled away). */
export function cursorViewportRow(terminal: Pick<Terminal, 'rows' | 'buffer'>): number {
  const buffer = terminal.buffer.active
  return buffer.baseY + buffer.cursorY - buffer.viewportY
}

const Spinner = () => (
  <svg className="animate-spin" width={12} height={12} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
  </svg>
)

interface VoiceFloatingButtonProps {
  terminalRef: RefObject<Terminal | null>
  containerRef: RefObject<HTMLElement | null>
  /** Keystrokes to type into the session. */
  onInput: (data: string) => void
  disabled?: boolean
  /** Bumped when the message is sent by other means than typing into the terminal (e.g. the mobile Enter key). */
  submitSignal?: number
}

export default function VoiceFloatingButton({ terminalRef, containerRef, onInput, disabled, submitSignal = 0 }: VoiceFloatingButtonProps) {
  const { t } = useAppTranslation()
  const voice = useVoiceInput({ onInput })
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const frameRef = useRef(0)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const hadFocusRef = useRef(false)

  // Sending the message ends dictation; anything still being recognised is dropped.
  useEffect(() => {
    if (submitSignal) voiceRef.current.cancel()
  }, [submitSignal])

  useEffect(() => {
    // The terminal is created after the first render; wait for it.
    let retry: ReturnType<typeof setTimeout> | null = null
    let detach: (() => void) | null = null
    const attach = () => {
      const terminal = terminalRef.current
      const container = containerRef.current
      if (!terminal || !container) {
        retry = setTimeout(attach, 300)
        return
      }
      detach = follow(terminal, container)
    }
    attach()
    return () => {
      if (retry) clearTimeout(retry)
      detach?.()
    }
  }, [terminalRef, containerRef])

  const follow = (terminal: Terminal, container: HTMLElement) => {
    const measure = () => {
      frameRef.current = 0
      const screen = container.querySelector('.xterm-screen')
      const parent = container.parentElement
      if (!screen || !parent) return
      const screenRect = screen.getBoundingClientRect()
      if (screenRect.height === 0) return
      const next = voiceButtonPosition({
        screen: screenRect,
        parent: parent.getBoundingClientRect(),
        rows: terminal.rows,
        cursorRow: cursorViewportRow(terminal),
      })
      setPosition((current) => (current && current.top === next.top && current.left === next.left ? current : next))
    }
    const schedule = () => {
      if (!frameRef.current) frameRef.current = requestAnimationFrame(measure)
    }
    schedule()
    const subscriptions = [
      terminal.onRender(schedule),
      terminal.onScroll(schedule),
      terminal.onResize(schedule),
      // Keys the user types (dictation itself bypasses xterm, so it never shows up here).
      terminal.onData((data) => {
        if (isSubmitKey(data)) voiceRef.current.cancel()
      }),
    ]
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    observer?.observe(container)
    return () => {
      subscriptions.forEach((subscription) => subscription.dispose())
      observer?.disconnect()
      if (frameRef.current) cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
  }

  if (!position) return null
  const listening = voice.state === 'recording'
  const busy = voice.state === 'connecting' || voice.state === 'finishing'
  const blocked = disabled && voice.state === 'idle'
  const label = t(voice.state === 'idle' ? 'voice.start' : 'voice.stop')

  return (
    <>
      {voice.error && (
        <div
          role="alert"
          className="pointer-events-none absolute z-20 max-w-[60%] truncate rounded bg-elevated px-2 py-0.5 text-xs text-danger shadow"
          style={{ top: position.top + VOICE_BUTTON_SIZE + 4, right: `calc(100% - ${position.left + VOICE_BUTTON_SIZE}px)` }}
        >
          {voice.error}
        </div>
      )}
      <button
        type="button"
        data-testid="voice-input-button"
        aria-label={label}
        title={label}
        aria-pressed={listening}
        aria-busy={busy}
        disabled={blocked}
        onPointerDown={(event) => {
          // Keep the terminal's input focus: remember it and stop the button from taking it.
          const active = document.activeElement
          hadFocusRef.current =
            event.pointerType === 'mouse' || Boolean(active && containerRef.current?.contains(active))
          event.preventDefault()
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          voice.toggle()
          // Touch keeps the soft keyboard hidden unless the terminal already had focus.
          if (hadFocusRef.current) terminalRef.current?.focus()
        }}
        className={`absolute z-20 flex items-center justify-center rounded-full border transition-colors ${
          listening
            ? 'animate-pulse border-danger bg-danger text-white'
            : 'border-border bg-elevated/90 text-secondary hover:text-primary'
        } ${blocked ? 'opacity-40' : ''}`}
        style={{ top: position.top, left: position.left, width: VOICE_BUTTON_SIZE, height: VOICE_BUTTON_SIZE }}
      >
        {busy ? <Spinner /> : <Microphone01Icon width={13} height={13} />}
      </button>
    </>
  )
}
