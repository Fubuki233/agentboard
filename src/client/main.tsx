import React from 'react'
import { createRoot } from 'react-dom/client'
import AuthGate from './components/AuthGate'
import ErrorBoundary from './components/ErrorBoundary'
import { clientLog } from './utils/clientLog'
import './styles/index.css'
import '@xterm/xterm/css/xterm.css'
import 'katex/dist/katex.min.css'
import { isIOSDevice, isIOSPWA } from './utils/device'
import { registerSW } from 'virtual:pwa-register'
import './i18n'
import { installBasePathFetch } from './lib/basePath'
import { adoptManualBackendSelection } from './lib/backendAddresses'
import { reloadOnServiceWorkerUpdate } from './utils/serviceWorkerUpdate'
import { installFrameJankMonitor } from './lib/frameJankMonitor'
import { installFocusTrace } from './lib/focusTrace'

installBasePathFetch()
adoptManualBackendSelection()
installFrameJankMonitor()
installFocusTrace()

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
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

// Add class for iOS safe area handling
if (isIOSDevice()) {
  document.documentElement.classList.add('ios')
}
if (isIOSPWA()) {
  document.documentElement.classList.add('ios-pwa')
}

if (import.meta.env.PROD) {
  reloadOnServiceWorkerUpdate()
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return
      // Long-lived PWA sessions may not reload often; periodically re-check for updates.
      setInterval(() => {
        void registration.update()
      }, 5 * 60 * 1000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          void registration.update()
        }
      })
    },
  })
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
