/**
 * ErrorBoundary.tsx - Catches uncaught React render errors so the app never
 * turns into a silent black screen, logs diagnostics to the server, and offers
 * one-click recovery (reset slot layout / switch slot / reload).
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { clientLog } from '../utils/clientLog'
import { clearSelectedSlot, getSelectedSlot } from '../lib/workspaceSlot'
import { useSettingsStore } from '../stores/settingsStore'
import { workspaceLayoutKey } from '../stores/workspaceLayoutScope'
import { safeStorage } from '../utils/storage'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    clientLog('client_react_error', {
      message: error.message,
      name: error.name,
      stack: error.stack?.slice(0, 1500) ?? null,
      componentStack: info.componentStack?.slice(0, 1500) ?? null,
      slot: getSelectedSlot(),
    })
  }

  private handleResetLayout = () => {
    const slot = getSelectedSlot()
    const systemUser = useSettingsStore.getState().selectedSystemUser ?? ''
    if (slot) {
      try {
        safeStorage.removeItem(workspaceLayoutKey(systemUser, slot))
      } catch {
        // ignore storage errors
      }
    }
    window.location.reload()
  }

  private handleSwitchSlot = () => {
    clearSelectedSlot()
    window.location.reload()
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <main className="flex min-h-[100dvh] w-full items-center justify-center bg-base p-6 text-primary">
        <div className="w-full max-w-md border border-danger/40 bg-elevated p-5 shadow-xl">
          <h1 className="text-sm font-semibold text-danger">
            Interface error / 界面渲染异常
          </h1>
          <p className="mt-2 break-words font-mono text-xs text-secondary">
            {error.message || String(error)}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleResetLayout}
              className="btn btn-primary text-xs"
            >
              Reset layout &amp; reload / 重置布局并刷新
            </button>
            <button
              type="button"
              onClick={this.handleSwitchSlot}
              className="btn text-xs"
            >
              Switch slot / 切换席位
            </button>
          </div>
        </div>
      </main>
    )
  }
}
