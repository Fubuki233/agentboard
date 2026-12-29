import React from 'react'
import { createRoot } from 'react-dom/client'
import AuthGate from './components/AuthGate'
import ErrorBoundary from './components/ErrorBoundary'
import { keepAnimationsInStep } from './lib/animationBeat'
import { clientLog } from './utils/clientLog'
import './styles/index.css'
import '@xterm/xterm/css/xterm.css'
import 'katex/dist/katex.min.css'
import { isIOSDevice, isIOSPWA } from './utils/device'
import './i18n'
import { installBasePathFetch } from './lib/basePath'
import { adoptManualBackendSelection } from './lib/backendAddresses'
import { reloadOnServiceWorkerUpdate, watchTyping } from './utils/serviceWorkerUpdate'
import { installFrameJankMonitor } from './lib/frameJankMonitor'
import { installFocusTrace } from './lib/focusTrace'
import { installKeyboardTrace } from './lib/keyboardTrace'
import { restorePageHandover, savePageHandover } from './lib/pageHandover'
import { getSelectedSlot } from './lib/workspaceSlot'
import { useChatStore } from './stores/chatStore'

installBasePathFetch()
adoptManualBackendSelection()
installFrameJankMonitor()
installFocusTrace()
installKeyboardTrace()
restorePageHandover()

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const handOverPage = () => savePageHandover(useChatStore.getState().selectedChatId, getSelectedSlot())
  window.addEventListener('pagehide', handOverPage)
  // A phone may drop a page in the background without another event.
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') handOverPage()
  })

  window.addEventListener('error', (event) => {
    clientLog('client_uncaught_error', {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      stack: event.error instanceof Error ? event.error.stack?.slice(0, 1500) ?? null : null,
    })
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    clientLog('client_unhandled_rejection', {
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack?.slice(0, 1500) ?? null : null,
    })
  })
}

keepAnimationsInStep()

// Add class for iOS safe area handling
if (isIOSDevice()) {
  document.documentElement.classList.add('ios')
}
if (isIOSPWA()) {
  document.documentElement.classList.add('ios-pwa')
}

if (import.meta.env.PROD) {
  reloadOnServiceWorkerUpdate(undefined, undefined, watchTyping())
  // Registered directly: the PWA plugin's registerSW reloads the page itself on every
  // update, with no way to hold that back while someone is typing.
  navigator.serviceWorker?.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
    .then((registration) => {
      const checkForUpdate = () => void registration.update().catch(() => {})
      // Long-lived PWA sessions may not reload often; periodically re-check for updates.
      setInterval(checkForUpdate, 5 * 60 * 1000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate()
      })
    })
    .catch((cause) => clientLog('service_worker_register_failed', { message: String(cause) }, 'warn'))
}

const container = document.getElementById('root')
if (!container) {
  throw new Error('Root element not found')
}

createRoot(container).render(
  <React.StrictMode>
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  </React.StrictMode>
)
