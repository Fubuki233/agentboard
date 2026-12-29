/**
 * useTouchCursor.ts - Reads charts by touch: press or slide sideways to move the shared
 * cursor, lift the finger to let go. Up and down still scrolls the panel.
 */
import { useEffect, type RefObject } from 'react'
import uPlot from 'uplot'

const HOLD_MS = 150
/** Sideways movement that means reading rather than scrolling. */
const SLIDE_PX = 6
const OFF_CHART = { left: -10, top: -10 }

export function useTouchCursor(ref: RefObject<HTMLElement>, syncKey: string | null) {
  useEffect(() => {
    const element = ref.current
    if (!element || syncKey === null) return
    let start: { x: number; y: number } | null = null
    let hold: ReturnType<typeof setTimeout> | undefined
    let reading = false

    const move = (cursor: { left: number; top: number }) => {
      for (const chart of uPlot.sync(syncKey).plots) chart.setCursor(cursor, true)
    }
    const read = (clientX: number) => {
      reading = true
      const { left, width } = element.getBoundingClientRect()
      move({ left: Math.max(0, Math.min(width - 1, clientX - left)), top: 0 })
    }
    const stop = () => {
      clearTimeout(hold)
      start = null
      if (reading) move(OFF_CHART)
      reading = false
    }

    const onStart = (event: TouchEvent) => {
      stop()
      if (event.touches.length > 1) return
      const { clientX: x, clientY: y } = event.touches[0]!
      start = { x, y }
      hold = setTimeout(() => read(x), HOLD_MS)
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!start || !touch) return
      const across = Math.abs(touch.clientX - start.x)
      const down = Math.abs(touch.clientY - start.y)
      if (!reading && Math.max(across, down) < SLIDE_PX) return
      if (!reading && down >= across) {
        stop()
        return
      }
      if (event.cancelable) event.preventDefault()
      read(touch.clientX)
    }
    const onEnd = (event: TouchEvent) => {
      // A finished reading is not a tap on the chart, nor a swipe that closes the drawer.
      if (reading) {
        event.stopPropagation()
        if (event.cancelable) event.preventDefault()
      }
      stop()
    }

    element.addEventListener('touchstart', onStart, { passive: true })
    element.addEventListener('touchmove', onMove, { passive: false })
    element.addEventListener('touchend', onEnd, { passive: false })
    element.addEventListener('touchcancel', stop)
    return () => {
      stop()
      element.removeEventListener('touchstart', onStart)
      element.removeEventListener('touchmove', onMove)
      element.removeEventListener('touchend', onEnd)
      element.removeEventListener('touchcancel', stop)
    }
  }, [ref, syncKey])
}
