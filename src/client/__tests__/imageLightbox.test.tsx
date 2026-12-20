import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import ImageLightbox, {
  clampImageScale,
  DOUBLE_TAP_ZOOM_SCALE,
  MAX_IMAGE_SCALE,
  MIN_IMAGE_SCALE,
  ZoomableImageCanvas,
} from '../components/ImageLightbox'

describe('ImageLightbox & ZoomableImageCanvas', () => {
  test('clamps zoom scale safely within bounds', () => {
    expect(clampImageScale(0.1)).toBe(MIN_IMAGE_SCALE)
    expect(clampImageScale(10)).toBe(MAX_IMAGE_SCALE)
    expect(clampImageScale(2.345)).toBe(2.35)
    expect(clampImageScale(Number.NaN)).toBe(1)
  })

  test('supports +/-/reset buttons, double-click toggle, wheel zoom, and 2-finger pinch zoom', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <ZoomableImageCanvas src="/preview/test.png" alt="schematic.png" />
      )
    })

    const canvas = () => renderer.root.findByProps({ 'data-testid': 'zoomable-image-canvas' })
    const resetBtn = () => renderer.root.findByProps({ 'data-testid': 'image-zoom-reset' })
    const zoomInBtn = () => renderer.root.findByProps({ 'data-testid': 'image-zoom-in' })
    const zoomOutBtn = () => renderer.root.findByProps({ 'data-testid': 'image-zoom-out' })

    expect(canvas().props['data-zoom-scale']).toBe('1')
    expect(resetBtn().children.join('')).toBe('100%')

    // Zoom in button
    act(() => {
      zoomInBtn().props.onClick()
    })
    expect(Number(canvas().props['data-zoom-scale'])).toBeGreaterThan(1.3)

    // Reset button
    act(() => {
      resetBtn().props.onClick()
    })
    expect(canvas().props['data-zoom-scale']).toBe('1')

    // Zoom out button
    act(() => {
      zoomOutBtn().props.onClick()
    })
    expect(Number(canvas().props['data-zoom-scale'])).toBeLessThan(1)

    // Double-click toggles to DOUBLE_TAP_ZOOM_SCALE and back to 1
    act(() => {
      resetBtn().props.onClick()
    })
    const img = renderer.root.findByType('img')
    act(() => {
      img.props.onDoubleClick({ stopPropagation: () => {}, clientX: 100, clientY: 100 })
    })
    expect(Number(canvas().props['data-zoom-scale'])).toBe(DOUBLE_TAP_ZOOM_SCALE)

    act(() => {
      img.props.onDoubleClick({ stopPropagation: () => {}, clientX: 100, clientY: 100 })
    })
    expect(canvas().props['data-zoom-scale']).toBe('1')

    // Wheel zoom in
    act(() => {
      canvas().props.onWheel({
        deltaY: -120,
        clientX: 100,
        clientY: 100,
        preventDefault: () => {},
        stopPropagation: () => {},
      })
    })
    expect(Number(canvas().props['data-zoom-scale'])).toBeGreaterThan(1.1)

    // Reset then simulate 2-finger pinch spread (100px -> 250px => 2.5x)
    act(() => {
      resetBtn().props.onClick()
    })
    act(() => {
      canvas().props.onTouchStart({
        touches: [
          { clientX: 100, clientY: 200 },
          { clientX: 200, clientY: 200 },
        ],
      })
    })
    act(() => {
      canvas().props.onTouchMove({
        preventDefault: () => {},
        touches: [
          { clientX: 50, clientY: 200 },
          { clientX: 300, clientY: 200 },
        ],
      })
    })
    expect(Number(canvas().props['data-zoom-scale'])).toBe(2.5)
  })

  test('ImageLightbox renders zoom controls and invokes onClose', () => {
    let closed = false
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <ImageLightbox
          src="/preview/pcb.png"
          alt="pcb.png"
          dataTestId="chat-image-lightbox"
          onClose={() => {
            closed = true
          }}
        />
      )
    })

    expect(renderer.root.findByProps({ 'data-testid': 'chat-image-lightbox' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-testid': 'image-zoom-in' })).toBeTruthy()
    act(() => {
      renderer.root.findByProps({ 'data-testid': 'image-lightbox-close' }).props.onClick()
    })
    expect(closed).toBe(true)
  })
})
