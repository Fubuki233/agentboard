interface ServiceWorkerControllerSource {
  controller: unknown
  addEventListener: (type: 'controllerchange', listener: () => void) => void
  removeEventListener: (type: 'controllerchange', listener: () => void) => void
}

export function reloadOnServiceWorkerUpdate(
  serviceWorker: ServiceWorkerControllerSource | undefined =
    typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
  reload: () => void = () => window.location.reload()
): () => void {
  if (!serviceWorker) return () => {}

  let controllerSeen = serviceWorker.controller !== null
    && serviceWorker.controller !== undefined
  let reloadRequested = false
  const handleControllerChange = () => {
    // Do not reload on a first-ever PWA install. Once a page already has (or
    // has seen) a controller, a controller change means a newer bundle took
    // over and the current JavaScript must be replaced.
    if (!controllerSeen) {
      controllerSeen = true
      return
    }
    if (reloadRequested) return
    reloadRequested = true
    reload()
  }

  serviceWorker.addEventListener('controllerchange', handleControllerChange)
  return () => {
    serviceWorker.removeEventListener('controllerchange', handleControllerChange)
  }
}
