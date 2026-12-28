/**
 * serviceWorkerUpdate.ts - Reloads the page once a newer build has taken over, but not
 * under someone who is typing: a reload closes a phone's keyboard.
 */
interface ServiceWorkerControllerSource {
  controller: unknown
  getRegistration?: () => Promise<{ active: unknown } | undefined>
  addEventListener: (type: 'controllerchange', listener: () => void) => void
  removeEventListener: (type: 'controllerchange', listener: () => void) => void
}

const NON_TEXT_INPUTS = new Set([
  'button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit',
])

/** An old page cannot load its remaining chunks after an update, so a pause ends the wait. */
export const TYPING_PAUSE_MS = 60_000

/** Whether an editable text field has focus. The terminal does not count: it keeps nothing unsent. */
export function isTypingText(doc: Document | undefined = globalThis.document): boolean {
  const active = doc?.activeElement as HTMLElement | null | undefined
  if (!active) return false
  if (active.isContentEditable) return true
  if (active.classList?.contains('xterm-helper-textarea')) return false
  const tag = active.tagName?.toUpperCase()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  const field = active as HTMLInputElement
  return !field.readOnly && !(tag === 'INPUT' && NON_TEXT_INPUTS.has(field.type))
}

/** Text field in use right now: focused, on screen, and touched within the last minute. */
export function watchTyping(doc: Document = document, now: () => number = Date.now): () => boolean {
  let usedAt = Number.NEGATIVE_INFINITY
  const markUsed = () => { usedAt = now() }
  doc.addEventListener('input', markUsed, true)
  doc.addEventListener('focusin', markUsed, true)
  return () => doc.visibilityState !== 'hidden' && now() - usedAt < TYPING_PAUSE_MS && isTypingText(doc)
}

export function reloadOnServiceWorkerUpdate(
  serviceWorker: ServiceWorkerControllerSource | undefined =
    typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
  reload: () => void = () => window.location.reload(),
  isTyping: () => boolean = isTypingText,
  retryMs = 1000
): () => void {
  if (!serviceWorker) return () => {}

  let controllerSeen = serviceWorker.controller !== null
    && serviceWorker.controller !== undefined
  // A page loaded with Shift+reload has no controller even though one is installed.
  void serviceWorker.getRegistration?.().then((registration) => {
    if (registration?.active) controllerSeen = true
  }).catch(() => {})
  let reloadRequested = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const reloadWhenIdle = () => {
    if (isTyping()) retry = setTimeout(reloadWhenIdle, retryMs)
    else reload()
  }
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
    reloadWhenIdle()
  }

  serviceWorker.addEventListener('controllerchange', handleControllerChange)
  return () => {
    clearTimeout(retry)
    serviceWorker.removeEventListener('controllerchange', handleControllerChange)
  }
}
