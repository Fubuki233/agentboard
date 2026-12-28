import { describe, expect, test } from 'bun:test'
import { isTypingText, reloadOnServiceWorkerUpdate, watchTyping } from '../utils/serviceWorkerUpdate'

function createServiceWorker(controller: unknown) {
  let listener: (() => void) | undefined
  return {
    source: {
      controller,
      addEventListener: (_type: 'controllerchange', next: () => void) => {
        listener = next
      },
      removeEventListener: (_type: 'controllerchange', next: () => void) => {
        if (listener === next) listener = undefined
      },
    },
    changeController: () => listener?.(),
    hasListener: () => Boolean(listener),
  }
}

describe('reloadOnServiceWorkerUpdate', () => {
  test('reloads once when an existing service worker is replaced', () => {
    const serviceWorker = createServiceWorker({ state: 'activated' })
    let reloads = 0
    const dispose = reloadOnServiceWorkerUpdate(
      serviceWorker.source,
      () => { reloads += 1 }
    )

    serviceWorker.changeController()
    serviceWorker.changeController()
    expect(reloads).toBe(1)

    dispose()
    expect(serviceWorker.hasListener()).toBe(false)
  })

  test('does not reload the first time a new installation takes control', () => {
    const serviceWorker = createServiceWorker(null)
    let reloads = 0
    reloadOnServiceWorkerUpdate(serviceWorker.source, () => { reloads += 1 })

    serviceWorker.changeController()
    expect(reloads).toBe(0)

    serviceWorker.changeController()
    expect(reloads).toBe(1)
  })
})

describe('reloadOnServiceWorkerUpdate while typing', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  test('waits while the user types, reloads once after typing stops', async () => {
    const serviceWorker = createServiceWorker({ state: 'activated' })
    let reloads = 0
    let typing = true
    reloadOnServiceWorkerUpdate(serviceWorker.source, () => { reloads += 1 }, () => typing, 5)

    serviceWorker.changeController()
    await wait(40)
    expect(reloads).toBe(0)

    typing = false
    await wait(40)
    expect(reloads).toBe(1)
    serviceWorker.changeController()
    await wait(40)
    expect(reloads).toBe(1)
  })

  test('the cleanup function cancels a pending reload', async () => {
    const serviceWorker = createServiceWorker({ state: 'activated' })
    let reloads = 0
    let typing = true
    const dispose = reloadOnServiceWorkerUpdate(serviceWorker.source, () => { reloads += 1 }, () => typing, 5)

    serviceWorker.changeController()
    dispose()
    typing = false
    await wait(40)
    expect(reloads).toBe(0)
  })
})

describe('isTypingText', () => {
  const gl = globalThis as unknown as Record<string, unknown>
  const originalHTMLElement = gl.HTMLElement

  function withFakeDom<T>(run: (make: (props: Record<string, unknown>) => Document) => T): T {
    class FakeHTMLElement {}
    gl.HTMLElement = FakeHTMLElement
    try {
      return run((props) => {
        const names = typeof props.className === 'string' ? props.className.split(' ') : []
        const el = Object.assign(new FakeHTMLElement(), {
          readOnly: false,
          isContentEditable: false,
          className: '',
          ...props,
          classList: { contains: (n: string) => names.includes(n) },
        })
        return { activeElement: el } as unknown as Document
      })
    } finally {
      gl.HTMLElement = originalHTMLElement
    }
  }

  test('true for a normal textarea, false for the terminal input, read-only and non-text inputs', () => {
    withFakeDom((make) => {
      expect(isTypingText(make({ tagName: 'TEXTAREA' }))).toBe(true)
      expect(isTypingText(make({ tagName: 'INPUT', type: 'text' }))).toBe(true)
      expect(isTypingText(make({ tagName: 'TEXTAREA', className: 'xterm-helper-textarea' }))).toBe(false)
      expect(isTypingText(make({ tagName: 'TEXTAREA', readOnly: true }))).toBe(false)
      expect(isTypingText(make({ tagName: 'INPUT', type: 'checkbox' }))).toBe(false)
      expect(isTypingText(make({ tagName: 'DIV' }))).toBe(false)
    })
  })
})

describe('watchTyping', () => {
  test('true only while a text field is focused, visible, and touched within the last minute', () => {
    const gl = globalThis as unknown as Record<string, unknown>
    const originalHTMLElement = gl.HTMLElement
    class FakeHTMLElement {}
    gl.HTMLElement = FakeHTMLElement
    try {
      const listeners = new Map<string, (e: unknown) => void>()
      const field = Object.assign(new FakeHTMLElement(), {
        tagName: 'TEXTAREA', readOnly: false, isContentEditable: false,
        classList: { contains: () => false },
      })
      const doc = {
        activeElement: field as unknown,
        visibilityState: 'visible',
        addEventListener: (type: string, fn: (e: unknown) => void) => void listeners.set(type, fn),
        removeEventListener: () => {},
      }
      let clock = 1_000_000
      const typing = watchTyping(doc as unknown as Document, () => clock)

      // Focused but no input or focusin seen yet: an abandoned field does not hold the reload.
      expect(typing()).toBe(false)
      listeners.get('input')?.({})
      expect(typing()).toBe(true)
      clock += 59_000
      expect(typing()).toBe(true)
      clock += 2_000
      expect(typing()).toBe(false)
      listeners.get('focusin')?.({})
      expect(typing()).toBe(true)
      doc.visibilityState = 'hidden'
      expect(typing()).toBe(false)
      doc.visibilityState = 'visible'
      doc.activeElement = null
      expect(typing()).toBe(false)
    } finally {
      gl.HTMLElement = originalHTMLElement
    }
  })
})
