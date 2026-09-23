import { useEffect, useRef, useState } from 'react'
import type { SendClientMessage } from '@shared/types'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface Props {
  sessionId: string
  enabled: boolean
  sendMessage: SendClientMessage
  metrics: { historySize: number; scrollPosition: number; paneHeight: number }
}

/** Draggable history scrollbar backed by tmux, independent of xterm scrollback. */
export default function TerminalScrollbar({ sessionId, enabled, sendMessage, metrics }: Props) {
  const { t } = useAppTranslation()
  const track = useRef<HTMLDivElement>(null)
  const dragOffset = useRef<number | null>(null)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  const requestedPosition = useRef(0)
  const [position, setPosition] = useState(0)
  const [height, setHeight] = useState(1)
  const thumbHeight = Math.min(height, Math.max(28, height * metrics.paneHeight / (metrics.historySize + metrics.paneHeight)))
  const travel = height - thumbHeight
  const thumbTop = metrics.historySize ? (1 - position / metrics.historySize) * travel : 0
  const interactive = enabled && metrics.historySize > 0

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
    if (dragOffset.current === null && pending.current === null) {
      setPosition(metrics.scrollPosition)
    }
  }, [metrics])

  const seek = (value: number) => {
    if (!interactive) return
    const next = Math.max(0, Math.min(metrics.historySize, Math.round(value)))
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
    seek((1 - top / travel) * metrics.historySize)
  }

  return (
    <div
      ref={track}
      role="scrollbar"
      aria-label={t('terminal.scrollHistory')}
      aria-controls="active-terminal-screen"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={metrics.historySize}
      aria-valuenow={metrics.historySize - position}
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
        dragOffset.current = null
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onLostPointerCapture={() => { dragOffset.current = null }}
      onPointerCancel={() => { dragOffset.current = null }}
      onKeyDown={(event) => {
        const targets: Record<string, number> = {
          ArrowUp: position + 1, ArrowDown: position - 1,
          PageUp: position + metrics.paneHeight, PageDown: position - metrics.paneHeight,
          Home: metrics.historySize, End: 0,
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
