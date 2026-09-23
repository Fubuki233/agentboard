import { useEffect, useRef, useState } from 'react'
import type { SendClientMessage } from '@shared/types'
import { useAppTranslation } from '../i18n/useAppTranslation'

/** Screens of virtual travel the jog thumb spans when a fullscreen app owns scrolling. */
const APP_SCREENS = 2
/** Approximate lines a fullscreen app scrolls per wheel notch. */
const LINES_PER_NOTCH = 3

interface Props {
  sessionId: string
  enabled: boolean
  sendMessage: SendClientMessage
  metrics: { historySize: number; scrollPosition: number; paneHeight: number; appMouse?: boolean; inCopyMode?: boolean }
}

/**
 * Draggable history scrollbar, independent of xterm scrollback. Backed by tmux
 * history, or - when a fullscreen app owns the mouse (e.g. Claude Code's
 * alternate-screen renderer, which keeps no tmux history) - by relative SGR
 * wheel events. The app's scroll position is unknown to us, so in that mode the
 * thumb is a jog control: it rests mid-track and springs back after each drag.
 */
export default function TerminalScrollbar({ sessionId, enabled, sendMessage, metrics }: Props) {
  const { t } = useAppTranslation()
  const track = useRef<HTMLDivElement>(null)
  const dragOffset = useRef<number | null>(null)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  const requestedPosition = useRef(0)
  const wheelRemainder = useRef(0)
  const [position, setPosition] = useState(0)
  const [height, setHeight] = useState(1)
  const appMode = metrics.appMouse === true
  const historySize = appMode ? metrics.paneHeight * APP_SCREENS : metrics.historySize
  const restPosition = appMode ? historySize / 2 : 0
  const thumbHeight = Math.min(height, Math.max(28, height * metrics.paneHeight / (historySize + metrics.paneHeight)))
  const travel = height - thumbHeight
  const thumbTop = historySize ? (1 - position / historySize) * travel : 0
  const interactive = enabled && historySize > 0

  useEffect(() => {
    const element = track.current
    if (!element) return
    const measure = () => setHeight(Math.max(1, element.clientHeight || 1))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current)
  }, [sessionId, enabled])

  useEffect(() => {
    if (appMode) return
    if (dragOffset.current === null && pending.current === null) {
      setPosition(metrics.scrollPosition)
    }
  }, [metrics, appMode])

  useEffect(() => {
    setPosition(restPosition)
    wheelRemainder.current = 0
  }, [restPosition])

  /** Scroll a mouse-owning app by `lines` (positive = up into history). */
  const wheel = (lines: number) => {
    wheelRemainder.current += lines / LINES_PER_NOTCH
    const notches = Math.trunc(wheelRemainder.current)
    wheelRemainder.current -= notches
    if (!notches) return
    // Wheel reports go to tmux copy-mode while it is on top, so leave it first.
    if (metrics.inCopyMode) sendMessage({ type: 'tmux-cancel-copy-mode', sessionId })
    // SGR mouse wheel: button 64 = scroll up, 65 = scroll down
    const report = `\x1b[<${notches > 0 ? 64 : 65};1;${Math.ceil(metrics.paneHeight / 2)}M`
    sendMessage({ type: 'terminal-input', sessionId, data: report.repeat(Math.abs(notches)) })
  }

  const seek = (value: number) => {
    if (!interactive) return
    const next = Math.max(0, Math.min(historySize, Math.round(value)))
    if (appMode) {
      wheel(next - position)
      setPosition(dragOffset.current === null ? restPosition : next)
      return
    }
    setPosition(next)
    requestedPosition.current = next
    if (pending.current) return
    pending.current = setTimeout(() => {
      sendMessage({ type: 'tmux-scroll-to', sessionId, position: requestedPosition.current })
      pending.current = null
    }, 16)
  }
  const seekPointer = (clientY: number) => {
    if (!track.current || travel <= 0) return
    const top = clientY - track.current.getBoundingClientRect().top - (dragOffset.current ?? thumbHeight / 2)
    seek((1 - top / travel) * historySize)
  }

  const endDrag = () => {
    if (dragOffset.current === null) return
    dragOffset.current = null
    if (appMode) setPosition(restPosition)
  }

  return (
    <div
      ref={track}
      role="scrollbar"
      aria-label={t('terminal.scrollHistory')}
      aria-controls="active-terminal-screen"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={historySize}
      aria-valuenow={historySize - position}
      aria-disabled={!interactive}
      tabIndex={interactive ? 0 : -1}
      className="absolute inset-y-0 right-0 z-20 w-[14px] touch-none select-none bg-elevated focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
      onPointerDown={(event) => {
        if (!interactive || event.button !== 0) return
        event.preventDefault()
        const relativeY = event.clientY - event.currentTarget.getBoundingClientRect().top
        dragOffset.current = relativeY >= thumbTop && relativeY <= thumbTop + thumbHeight ? relativeY - thumbTop : thumbHeight / 2
        event.currentTarget.setPointerCapture(event.pointerId)
        event.currentTarget.focus()
        seekPointer(event.clientY)
      }}
      onPointerMove={(event) => { if (dragOffset.current !== null) seekPointer(event.clientY) }}
      onPointerUp={(event) => {
        if (dragOffset.current === null) return
        seekPointer(event.clientY)
        endDrag()
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onLostPointerCapture={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(event) => {
        const targets: Record<string, number> = {
          ArrowUp: position + 1, ArrowDown: position - 1,
          PageUp: position + metrics.paneHeight, PageDown: position - metrics.paneHeight,
          Home: historySize, End: 0,
        }
        const target = targets[event.key]
        if (target === undefined) return
        event.preventDefault()
        event.stopPropagation()
        seek(target)
      }}
    >
      <div
        data-testid="terminal-scrollbar-thumb"
        aria-hidden="true"
        className="absolute inset-x-[3px] rounded-full bg-muted"
        style={{ height: thumbHeight, top: thumbTop, opacity: interactive ? 1 : 0.25 }}
      />
    </div>
  )
}
