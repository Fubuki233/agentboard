// bridge.js - Bridges Agentboard's iframe host with cweijan/vscode-office's webview SPA.
// Loaded synchronously before the Vite module bundle so #office-configs and
// window.acquireVsCodeApi() are ready when main.tsx initializes.
(function initAgentboardOfficeBridge() {
  const params = new URLSearchParams(window.location.search)
  const route = params.get('route') || ''
  const lang = params.get('lang') || 'en'
  const theme = params.get('theme') === 'light' ? 'light' : 'dark'
  const channel = params.get('channel') || ''

  const configMeta = document.getElementById('office-configs')
  if (configMeta) {
    // Intentionally omit sponsorBaseUrl so upstream Sponsor / SponsorBar render null.
    configMeta.setAttribute(
      'data-config',
      JSON.stringify({
        route,
        language: lang,
      })
    )
  }

  function applyTheme(nextTheme) {
    const isDark = nextTheme !== 'light'
    const root = document.documentElement
    root.style.setProperty('--vscode-editor-background', isDark ? '#18181b' : '#ffffff')
    root.style.setProperty('--vscode-editor-foreground', isDark ? '#e4e4e7' : '#18181b')
    root.style.setProperty('--vscode-sideBar-background', isDark ? '#1f1f23' : '#f4f4f5')
    root.style.setProperty('--vscode-sideBar-foreground', isDark ? '#d4d4d8' : '#27272a')
    root.style.setProperty('--vscode-panel-border', isDark ? '#3f3f46' : '#e4e4e7')
    root.style.setProperty('--vscode-input-background', isDark ? '#27272a' : '#ffffff')
    root.style.setProperty('--vscode-input-foreground', isDark ? '#f4f4f5' : '#18181b')
    root.style.setProperty('--vscode-focusBorder', '#6366f1')
    root.style.colorScheme = isDark ? 'dark' : 'light'
    if (document.body) {
      document.body.classList.toggle('office-dark', isDark)
    }
  }

  applyTheme(theme)
  if (!document.body) {
    window.addEventListener('DOMContentLoaded', function onReady() {
      applyTheme(theme)
    }, { once: true })
  }

  let savedState = undefined
  const vscodeApi = {
    postMessage(message) {
      if (!window.parent || window.parent === window) return
      window.parent.postMessage(
        {
          __agentboardOfficeViewer: true,
          channel,
          message,
        },
        window.location.origin
      )
    },
    getState() {
      return savedState
    },
    setState(state) {
      savedState = state
      return state
    },
  }

  window.acquireVsCodeApi = function acquireVsCodeApi() {
    return vscodeApi
  }

  window.addEventListener('message', function onHostMessage(event) {
    if (event.origin !== window.location.origin) return
    const payload = event.data
    if (!payload || payload.__agentboardOfficeHost !== true) return
    if (channel && payload.channel !== channel) return

    if (payload.type === '__setTheme') {
      applyTheme(payload.content === 'light' ? 'light' : 'dark')
      return
    }

    if (payload.type === '__triggerSave') {
      const saveEvent = new KeyboardEvent('keydown', {
        key: 's',
        code: 'KeyS',
        keyCode: 83,
        which: 83,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      window.dispatchEvent(saveEvent)
      return
    }

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: payload.type,
          content: payload.content,
        },
        origin: window.location.origin,
      })
    )
  })
})()
