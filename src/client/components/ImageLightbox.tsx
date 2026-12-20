/**
 * ImageLightbox.tsx - Zoomable, pannable image viewer and fullscreen lightbox.
 * Supports mobile two-finger pinch-to-zoom, single-finger pan when zoomed,
 * double-tap / double-click zoom toggle, mouse wheel zoom, drag pan, and
 * explicit +/-/reset toolbar controls.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Maximize02Icon,
  MinusIcon,
  PlusIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'

export const MIN_IMAGE_SCALE = 0.5
export const MAX_IMAGE_SCALE = 6
export const DOUBLE_TAP_ZOOM_SCALE = 2.5

export function clampImageScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.min(MAX_IMAGE_SCALE, Math.max(MIN_IMAGE_SCALE, Math.round(scale * 100) / 100))
}

interface TouchLike {
  clientX: number
  clientY: number
}

function touchDistance(a: TouchLike, b: TouchLike): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function touchMidpoint(a: TouchLike, b: TouchLike): { x: number; y: number } {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
}

export interface ZoomableImageCanvasProps {
  src: string
  alt: string
  className?: string
  imageClassName?: string
  onLoad?: () => void
  onError?: () => void
  onBackdropClick?: () => void
  onOpenFullscreen?: () => void
  showControls?: boolean
}

export function ZoomableImageCanvas({
  src,
  alt,
  className = '',
  imageClassName = '',
  onLoad,
  onError,
  onBackdropClick,
  onOpenFullscreen,
  showControls = true,
}: ZoomableImageCanvasProps) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  const scaleRef = useRef(1)
  const offsetRef = useRef({ x: 0, y: 0 })
  const containerRef = useRef<HTMLDivElement>(null)
  const pointerDragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)
  const pinchRef = useRef<{
    startDist: number
    startScale: number
    startMid: { x: number; y: number }
    originOffset: { x: number; y: number }
  } | null>(null)
  const touchPanRef = useRef<{
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null)
  const suppressBackdropClickRef = useRef(false)

  scaleRef.current = scale
  offsetRef.current = offset

  useEffect(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [src])

  const applyScale = useCallback((nextScaleRaw: number, focusClient?: { x: number; y: number }) => {
    const prevScale = scaleRef.current
    const nextScale = clampImageScale(nextScaleRaw)
    if (nextScale <= 1) {
      setScale(nextScale)
      setOffset({ x: 0, y: 0 })
      return
    }
    if (focusClient && containerRef.current && prevScale > 0) {
      const rect = containerRef.current.getBoundingClientRect()
      const cx = focusClient.x - (rect.left + rect.width / 2)
      const cy = focusClient.y - (rect.top + rect.height / 2)
      const ratio = nextScale / prevScale
      const cur = offsetRef.current
      setOffset({
        x: cx - (cx - cur.x) * ratio,
        y: cy - (cy - cur.y) * ratio,
      })
    }
    setScale(nextScale)
  }, [])

  const zoomIn = useCallback(() => {
    applyScale(scaleRef.current * 1.35)
  }, [applyScale])

  const zoomOut = useCallback(() => {
    applyScale(scaleRef.current / 1.35)
  }, [applyScale])

  const resetZoom = useCallback(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const toggleDoubleTapZoom = useCallback(
    (clientX: number, clientY: number) => {
      if (scaleRef.current > 1.05) {
        resetZoom()
      } else {
        applyScale(DOUBLE_TAP_ZOOM_SCALE, { x: clientX, y: clientY })
      }
    },
    [applyScale, resetZoom]
  )

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      event.preventDefault()
      event.stopPropagation()
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18
      applyScale(scaleRef.current * factor, { x: event.clientX, y: event.clientY })
    },
    [applyScale]
  )

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    // Touch is handled by dedicated touch handlers (for 2-finger pinch + double-tap).
    if (event.pointerType === 'touch') return
    if (event.button !== 0 || scaleRef.current <= 1) return
    event.preventDefault()
    pointerDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offsetRef.current.x,
      originY: offsetRef.current.y,
      moved: false,
    }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }, [])

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      drag.moved = true
      suppressBackdropClickRef.current = true
    }
    setOffset({ x: drag.originX + dx, y: drag.originY + dy })
  }, [])

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    pointerDragRef.current = null
    setDragging(false)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }, [])

  const handleTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 2) {
      const a = event.touches[0]!
      const b = event.touches[1]!
      touchPanRef.current = null
      lastTapRef.current = null
      pinchRef.current = {
        startDist: Math.max(1, touchDistance(a, b)),
        startScale: scaleRef.current,
        startMid: touchMidpoint(a, b),
        originOffset: { ...offsetRef.current },
      }
      suppressBackdropClickRef.current = true
      return
    }
    if (event.touches.length === 1) {
      const touch = event.touches[0]!
      pinchRef.current = null
      if (scaleRef.current > 1) {
        touchPanRef.current = {
          startX: touch.clientX,
          startY: touch.clientY,
          originX: offsetRef.current.x,
          originY: offsetRef.current.y,
          moved: false,
        }
      } else {
        touchPanRef.current = null
      }
    }
  }, [])

  const handleTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 2 && pinchRef.current) {
      event.preventDefault()
      const a = event.touches[0]!
      const b = event.touches[1]!
      const dist = touchDistance(a, b)
      const mid = touchMidpoint(a, b)
      const nextScale = clampImageScale(
        pinchRef.current.startScale * (dist / pinchRef.current.startDist)
      )
      if (nextScale <= 1) {
        setScale(nextScale)
        setOffset({ x: 0, y: 0 })
        return
      }
      const rect = containerRef.current?.getBoundingClientRect()
      if (rect) {
        const startCx = pinchRef.current.startMid.x - (rect.left + rect.width / 2)
        const startCy = pinchRef.current.startMid.y - (rect.top + rect.height / 2)
        const curCx = mid.x - (rect.left + rect.width / 2)
        const curCy = mid.y - (rect.top + rect.height / 2)
        const ratio = nextScale / Math.max(0.01, pinchRef.current.startScale)
        setOffset({
          x: curCx - (startCx - pinchRef.current.originOffset.x) * ratio,
          y: curCy - (startCy - pinchRef.current.originOffset.y) * ratio,
        })
      }
      setScale(nextScale)
      return
    }
    if (event.touches.length === 1 && touchPanRef.current) {
      const touch = event.touches[0]!
      const dx = touch.clientX - touchPanRef.current.startX
      const dy = touch.clientY - touchPanRef.current.startY
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        touchPanRef.current.moved = true
        suppressBackdropClickRef.current = true
      }
      setOffset({
        x: touchPanRef.current.originX + dx,
        y: touchPanRef.current.originY + dy,
      })
    }
  }, [])

  const handleTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      if (pinchRef.current && event.touches.length < 2) {
        pinchRef.current = null
        return
      }
      const pan = touchPanRef.current
      touchPanRef.current = null
      if (pan?.moved) return
      if (event.touches.length === 0 && event.changedTouches.length === 1) {
        const touch = event.changedTouches[0]!
        const now = Date.now()
        const prev = lastTapRef.current
        if (
          prev &&
          now - prev.time < 320 &&
          Math.hypot(touch.clientX - prev.x, touch.clientY - prev.y) < 28
        ) {
          lastTapRef.current = null
          suppressBackdropClickRef.current = true
          toggleDoubleTapZoom(touch.clientX, touch.clientY)
        } else {
          lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY }
        }
      }
    },
    [toggleDoubleTapZoom]
  )

  const handleContainerClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (suppressBackdropClickRef.current) {
        suppressBackdropClickRef.current = false
        return
      }
      if (event.target === event.currentTarget) {
        onBackdropClick?.()
      }
    },
    [onBackdropClick]
  )

  const handleImageDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLImageElement>) => {
      event.stopPropagation()
      toggleDoubleTapZoom(event.clientX, event.clientY)
    },
    [toggleDoubleTapZoom]
  )

  const zoomPercent = Math.round(scale * 100)

  return (
    <div
      ref={containerRef}
      data-testid="zoomable-image-canvas"
      data-zoom-scale={String(scale)}
      className={`relative flex h-full w-full select-none items-center justify-center overflow-hidden touch-none ${
        scale > 1 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'
      } ${className}`}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={handleContainerClick}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        onLoad={onLoad}
        onError={onError}
        onDoubleClick={handleImageDoubleClick}
        style={{
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          transformOrigin: 'center center',
          transition: dragging || pinchRef.current ? 'none' : 'transform 120ms ease-out',
        }}
        className={`max-h-full max-w-full object-contain will-change-transform ${imageClassName}`}
      />

      {showControls && (
        <div
          className="pointer-events-auto absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-black/75 px-2 py-1 text-white shadow-lg backdrop-blur-md"
          data-testid="image-zoom-controls"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={zoomOut}
            disabled={scale <= MIN_IMAGE_SCALE}
            aria-label="缩小图片"
            title="缩小 (-)"
            data-testid="image-zoom-out"
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15 disabled:opacity-35 md:h-8 md:w-8"
          >
            <MinusIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={resetZoom}
            aria-label="重置缩放"
            title="重置为 100% (0)"
            data-testid="image-zoom-reset"
            className="min-w-[52px] rounded-full px-2 py-1 font-mono text-xs tabular-nums text-white/95 transition-colors hover:bg-white/15"
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            onClick={zoomIn}
            disabled={scale >= MAX_IMAGE_SCALE}
            aria-label="放大图片"
            title="放大 (+)"
            data-testid="image-zoom-in"
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15 disabled:opacity-35 md:h-8 md:w-8"
          >
            <PlusIcon className="h-4 w-4" />
          </button>
          {onOpenFullscreen && (
            <button
              type="button"
              onClick={onOpenFullscreen}
              aria-label="全屏查看图片"
              title="全屏查看"
              data-testid="image-zoom-fullscreen"
              className="ml-0.5 flex h-9 w-9 items-center justify-center rounded-full border-l border-white/15 pl-1 text-white/90 transition-colors hover:bg-white/15 md:h-8 md:w-8"
            >
              <Maximize02Icon className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export interface ImageLightboxProps {
  src: string
  alt: string
  title?: string
  ariaLabel?: string
  closeLabel?: string
  dataTestId?: string
  onClose: () => void
}

export default function ImageLightbox({
  src,
  alt,
  title,
  ariaLabel,
  closeLabel = '关闭图片预览',
  dataTestId = 'image-lightbox',
  onClose,
}: ImageLightboxProps) {
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const node = (
    <div
      className="fixed inset-0 z-[120] flex flex-col bg-black/92 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel || `图片预览 ${title || alt}`}
      data-testid={dataTestId}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 md:px-6">
        <span className="min-w-0 truncate font-mono text-xs text-white/85">
          {title || alt}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          data-testid="image-lightbox-close"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white transition-colors hover:bg-white/20 md:h-9 md:w-9"
        >
          <XCloseIcon className="h-5 w-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 px-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6 md:pb-6">
        <ZoomableImageCanvas
          src={src}
          alt={alt}
          imageClassName="rounded-lg shadow-2xl"
          onBackdropClick={onClose}
        />
      </div>
    </div>
  )

  return typeof document === 'undefined' || !document.body
    ? node
    : createPortal(node, document.body)
}
