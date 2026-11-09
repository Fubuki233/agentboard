/**
 * SashRatioTag.tsx - Shows the split ratio beside a divider while it is dragged.
 */
import { useEffect, useState, type RefObject } from 'react'

export default function SashRatioTag({ containerRef }: { containerRef: RefObject<HTMLElement> }) {
  const [tag, setTag] = useState<{ x: number; y: number; text: string } | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let cleanup: (() => void) | null = null

    const start = (down: PointerEvent) => {
      const sash = (down.target as Element | null)?.closest?.('.dv-sash') as HTMLElement | null
      const split = sash?.closest('.dv-split-view-container') as HTMLElement | null
      if (!sash || !split) return
      const vertical = split.classList.contains('dv-vertical')
      const move = (event: PointerEvent) => {
        const box = split.getBoundingClientRect()
        const sashBox = sash.getBoundingClientRect()
        const ratio = vertical
          ? (sashBox.top + sashBox.height / 2 - box.top) / box.height
          : (sashBox.left + sashBox.width / 2 - box.left) / box.width
        const first = Math.round(ratio * 100)
        const host = container.getBoundingClientRect()
        setTag({ x: event.clientX - host.left, y: event.clientY - host.top, text: `${first}%  /  ${100 - first}%` })
      }
      const end = () => {
        cleanup?.()
        cleanup = null
        setTag(null)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
      cleanup = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
    }

    container.addEventListener('pointerdown', start, true)
    return () => {
      container.removeEventListener('pointerdown', start, true)
      cleanup?.()
    }
  }, [containerRef])

  if (!tag) return null
  return (
    <div
      data-testid="sash-ratio"
      className="pointer-events-none absolute z-40 -translate-x-1/2 -translate-y-1/2 rounded-lg border border-accent bg-surface px-3 py-1 font-mono text-xs text-accent"
      style={{ left: tag.x, top: tag.y }}
    >
      {tag.text}
    </div>
  )
}
