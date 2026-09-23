import { describe, expect, test } from 'bun:test'
import { reloadOnServiceWorkerUpdate } from '../utils/serviceWorkerUpdate'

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
