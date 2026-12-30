/**
 * PreviewPanel.tsx - Embedded Dockview web preview tab (VS Code Simple Browser
 * style) for forwarded local frontend ports.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from 'dockview-react'
import {
  Globe01Icon,
  LinkExternal01Icon,
  Monitor01Icon,
  Phone01Icon,
  RefreshCw01Icon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import { sanitizePreviewNextPath } from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { openPortInNewTab, requestPortTicket } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import PaneDim from './PaneDim'
import { ExplorerContextMenu, type MenuEntry } from './explorer/ExplorerContextMenu'
import type { PreviewTabParams } from './workspaceContext'
import {
  closeAllTabs,
  closeOtherTabs,
  closeTabsToRight,
  splitTabRight,
} from './workspaceHooks'

export function PreviewPanel({ api, params }: IDockviewPanelProps<PreviewTabParams>) {
  const { t } = useAppTranslation()
  const entry = usePortForwardStore((state) => state.ports.find((item) => item.port === params.port))
  const authRequired = usePortForwardStore((state) => state.config.authRequired === true)
  const protocol = entry?.protocol ?? 'http'

  const [pathValue, setPathValue] = useState(() => sanitizePreviewNextPath(params.nextPath))
  const [iframeSrc, setIframeSrc] = useState<string | null>(null)
  const [displayUrl, setDisplayUrl] = useState<string>('')
  const [mode, setMode] = useState<'subdomain' | 'direct'>('subdomain')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [viewport, setViewport] = useState<'full' | 'mobile'>('full')
  const [reloadNonce, setReloadNonce] = useState(0)

  const loadPreview = useCallback(async (nextPath: string) => {
    setLoading(true)
    setError(null)
    try {
      const ticket = await requestPortTicket(params.port, {
        nextPath: sanitizePreviewNextPath(nextPath),
        protocol,
      })
      setDisplayUrl(ticket.displayUrl)
      setMode(ticket.mode)
      setIframeSrc(ticket.url)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ports.openFailed'))
      setLoading(false)
    }
  }, [params.port, protocol, t])

  useEffect(() => {
    const targetPath = sanitizePreviewNextPath(params.nextPath)
    setPathValue(targetPath)
    void loadPreview(targetPath)
  }, [loadPreview, params.nextPath, reloadNonce])

  const handleNavigate = (event: FormEvent) => {
    event.preventDefault()
    const normalized = sanitizePreviewNextPath(pathValue)
    setPathValue(normalized)
    void loadPreview(normalized)
  }

  const handleOpenExternal = () => {
    const normalizedPath = sanitizePreviewNextPath(pathValue)
    if (!authRequired && displayUrl) {
      const origin = new URL(displayUrl).origin
      window.open(`${origin}${normalizedPath}`, '_blank', 'noopener')
      return
    }
    void openPortInNewTab(params.port, {
      nextPath: normalizedPath,
      protocol,
    })
  }

  return (
    <div className="relative flex h-full flex-col bg-base" data-testid={`preview-panel-${params.port}`}>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-sidebar px-2 py-1.5">
        <button
          type="button"
          onClick={() => setReloadNonce((n) => n + 1)}
          title={t('ports.reload')}
          aria-label={t('ports.reload')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-secondary hover:bg-hover hover:text-primary"
        >
          <RefreshCw01Icon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>

        <form onSubmit={handleNavigate} className="flex min-w-0 flex-1 items-center rounded border border-border bg-base px-2 py-1">
          <span className="shrink-0 font-mono text-xs text-muted">
            {displayUrl ? new URL(displayUrl).origin : `:${params.port}`}
          </span>
          <input
            type="text"
            value={pathValue}
            onChange={(e) => setPathValue(e.target.value)}
            aria-label={t('ports.previewPath')}
            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-primary focus:outline-none"
          />
        </form>

        <div className="flex shrink-0 items-center rounded border border-border p-0.5">
          <button
            type="button"
            onClick={() => setViewport('full')}
            title={t('ports.desktopViewport')}
            aria-label={t('ports.desktopViewport')}
            aria-pressed={viewport === 'full'}
            className={`flex h-6 w-6 items-center justify-center rounded ${
              viewport === 'full' ? 'bg-hover text-accent' : 'text-muted hover:text-primary'
            }`}
          >
            <Monitor01Icon className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            title={t('ports.mobileViewport')}
            aria-label={t('ports.mobileViewport')}
            aria-pressed={viewport === 'mobile'}
            className={`flex h-6 w-6 items-center justify-center rounded ${
              viewport === 'mobile' ? 'bg-hover text-accent' : 'text-muted hover:text-primary'
            }`}
          >
            <Phone01Icon className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleOpenExternal}
          title={t('ports.openInBrowser')}
          aria-label={t('ports.openInBrowser')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-secondary hover:bg-hover hover:text-primary"
        >
          <LinkExternal01Icon className="h-3.5 w-3.5" />
        </button>
      </div>

      {mode === 'direct' && typeof window !== 'undefined' && window.location.protocol === 'https:' && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-secondary">
          <span className="truncate">{t('ports.configureProxyHint')}</span>
          <button
            type="button"
            onClick={handleOpenExternal}
            className="shrink-0 rounded border border-border px-2 py-0.5 text-[11px] text-primary hover:bg-hover"
          >
            {t('ports.openInBrowser')}
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 justify-center overflow-auto bg-base">
        {error ? (
          <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-xs text-danger">{error}</p>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="rounded border border-border px-3 py-1 text-xs text-primary hover:bg-hover"
            >
              {t('common.retry')}
            </button>
          </div>
        ) : iframeSrc ? (
          <iframe
            key={`${params.port}-${reloadNonce}-${iframeSrc}`}
            src={iframeSrc}
            title={`Port ${params.port}`}
            allow="clipboard-read; clipboard-write"
            onLoad={() => setLoading(false)}
            className={`h-full border-0 bg-white ${
              viewport === 'mobile' ? 'w-[390px] border-x border-border shadow-md' : 'w-full'
            }`}
          />
        ) : (
          <div className="flex items-center justify-center text-xs text-muted">
            {t('common.loading')}
          </div>
        )}
      </div>

      <PaneDim api={api} />
    </div>
  )
}

export function PreviewTab({ api, containerApi, params }: IDockviewPanelHeaderProps<PreviewTabParams>) {
  const { t } = useAppTranslation()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const entry = usePortForwardStore((state) => state.ports.find((item) => item.port === params.port))
  const close = () => containerApi.getPanel(api.id) && api.close()
  const title = entry?.label ? `${entry.label} (${params.port})` : `:${params.port}`

  const groupPanels = api.group?.panels ?? []
  const myIndex = groupPanels.findIndex((panel) => panel.id === api.id)
  const entries: MenuEntry[] = menu
    ? [
        { label: '关闭', onSelect: close },
        { label: '关闭其他', disabled: groupPanels.length <= 1, onSelect: () => closeOtherTabs(api) },
        { label: '关闭右侧', disabled: myIndex < 0 || myIndex >= groupPanels.length - 1, onSelect: () => closeTabsToRight(api) },
        { label: '全部关闭', onSelect: () => closeAllTabs(api) },
        'separator',
        { label: '向右拆分', onSelect: () => splitTabRight(api, containerApi) },
      ]
    : []

  return (
    <div
      className="ab-tab flex h-full items-center gap-[7px] pl-[12px] pr-[6px]"
      data-testid={`preview-tab-${params.port}`}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation?.()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      onAuxClick={(event) => {
        if (event.button === 1) close()
      }}
    >
      <Globe01Icon className="h-[13px] w-[13px] shrink-0 text-accent" aria-hidden="true" />
      <span className="max-w-[160px] ab-tab-name truncate font-mono text-[12px]">{title}</span>
      <button
        type="button"
        data-testid={`preview-tab-close-${params.port}`}
        aria-label={t('workspace.closeTab')}
        title={t('workspace.closeTab')}
        onClick={(event) => {
          event.stopPropagation()
          close()
        }}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        <XCloseIcon width={16} height={16} />
      </button>
      {menu && (
        <ExplorerContextMenu
          x={menu.x}
          y={menu.y}
          entries={entries}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}
