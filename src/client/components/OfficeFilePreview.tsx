// OfficeFilePreview.tsx - Hosts the isolated cweijan/vscode-office webview iframe
// and bridges its acquireVsCodeApi() protocol to Agentboard file preview & save APIs.
import { useCallback, useEffect, useId, useMemo, useRef } from 'react'
import { fileExtension, type OfficeViewerRoute } from '@shared/filePreview'
import { appPath } from '../lib/basePath'
import { useThemeStore } from '../stores/themeStore'
import { useAppTranslation } from '../i18n/useAppTranslation'

export interface OfficeFilePreviewProps {
  route: OfficeViewerRoute
  fileName: string
  filePath: string
  /** Same-origin URL from which the viewer fetches file bytes or SVG text. */
  fetchUrl: string
  mimeType: string
  readOnly: boolean
  reloadKey?: number
  onReady?: () => void
  onError?: (message: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onSaveBytes?: (bytes: Uint8Array) => Promise<boolean>
  onSwitchToSource?: () => void
  onRegisterTriggerSave?: (trigger: (() => Promise<boolean>) | null) => void
}

interface ViewerMessageEnvelope {
  __agentboardOfficeViewer?: boolean
  channel?: string
  message?: {
    type?: string
    content?: unknown
  }
}

const SAVE_TRIGGER_TIMEOUT_MS = 15_000

function triggerBrowserDownload(bytes: Uint8Array, fileName: string): void {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function saveAsFileName(currentName: string, ext?: string): string {
  const cleanExt = (ext || 'xlsx').replace(/^\.+/, '').toLowerCase()
  const dot = currentName.lastIndexOf('.')
  const stem = dot > 0 ? currentName.slice(0, dot) : currentName
  return `${stem}.${cleanExt}`
}

export function officeViewerIframeUrl(
  route: OfficeViewerRoute,
  lang: string,
  theme: 'dark' | 'light',
  channel: string
): string {
  const params = new URLSearchParams({
    route,
    lang: lang.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en',
    theme,
    channel,
  })
  const entry = route === 'pdf' ? '/office-viewer/pdf/viewer.html' : '/office-viewer/index.html'
  return appPath(`${entry}?${params.toString()}`)
}

export default function OfficeFilePreview({
  route,
  fileName,
  filePath,
  fetchUrl,
  mimeType,
  readOnly,
  reloadKey = 0,
  onReady,
  onError,
  onDirtyChange,
  onSaveBytes,
  onSwitchToSource,
  onRegisterTriggerSave,
}: OfficeFilePreviewProps) {
  const { i18n, t } = useAppTranslation()
  const theme = useThemeStore((state) => state.theme)
  const rawId = useId()
  const channel = useMemo(() => `ab-office-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}-${reloadKey}`, [rawId, reloadKey])
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const initialThemeRef = useRef(theme)

  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange
  const onSaveBytesRef = useRef(onSaveBytes)
  onSaveBytesRef.current = onSaveBytes
  const onSwitchToSourceRef = useRef(onSwitchToSource)
  onSwitchToSourceRef.current = onSwitchToSource

  const pendingSaveRef = useRef<{
    resolve: (ok: boolean) => void
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const saveInFlightRef = useRef(false)
  const lastSavedDigestRef = useRef<{ length: number; at: number } | null>(null)

  const postToIframe = useCallback(
    (type: string, content?: unknown) => {
      const target = iframeRef.current?.contentWindow
      if (!target) return
      target.postMessage(
        {
          __agentboardOfficeHost: true,
          channel,
          type,
          content,
        },
        window.location.origin
      )
    },
    [channel]
  )

  const iframeSrc = useMemo(
    () => officeViewerIframeUrl(route, i18n.language || 'en', initialThemeRef.current, channel),
    [route, i18n.language, channel]
  )

  useEffect(() => {
    postToIframe('__setTheme', theme)
  }, [postToIframe, theme])

  const triggerSave = useCallback((): Promise<boolean> => {
    if (readOnly || !onSaveBytesRef.current) return Promise.resolve(false)
    if (pendingSaveRef.current) {
      clearTimeout(pendingSaveRef.current.timer)
      pendingSaveRef.current.resolve(false)
      pendingSaveRef.current = null
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (pendingSaveRef.current?.resolve === resolve) {
          pendingSaveRef.current = null
          resolve(false)
        }
      }, SAVE_TRIGGER_TIMEOUT_MS)
      pendingSaveRef.current = { resolve, timer }
      postToIframe('__triggerSave')
    })
  }, [postToIframe, readOnly])

  useEffect(() => {
    if (!onRegisterTriggerSave) return
    onRegisterTriggerSave(!readOnly && onSaveBytesRef.current ? triggerSave : null)
    return () => {
      onRegisterTriggerSave(null)
      if (pendingSaveRef.current) {
        clearTimeout(pendingSaveRef.current.timer)
        pendingSaveRef.current.resolve(false)
        pendingSaveRef.current = null
      }
    }
  }, [onRegisterTriggerSave, readOnly, triggerSave])

  useEffect(() => {
    const controller = new AbortController()
    const ext = fileExtension(fileName)

    const resolvePendingSave = (ok: boolean) => {
      const pending = pendingSaveRef.current
      if (!pending) return
      clearTimeout(pending.timer)
      pendingSaveRef.current = null
      pending.resolve(ok)
    }

    const sendOpenPayload = async () => {
      if (route === 'svg') {
        try {
          const response = await fetch(fetchUrl, { signal: controller.signal })
          if (!response.ok) {
            throw new Error(t('files.previewFailed'))
          }
          const content = await response.text()
          postToIframe('open', {
            ext: ext || '.svg',
            path: filePath,
            fileName,
            content,
            readOnly,
            nonce: Date.now(),
          })
          onReadyRef.current?.()
        } catch (err) {
          if (controller.signal.aborted) return
          onErrorRef.current?.(err instanceof Error ? err.message : t('files.previewFailed'))
        }
        return
      }

      postToIframe('open', {
        ext,
        path: fetchUrl,
        fileName,
        documentCacheId: `agentboard:${filePath}`,
        readOnly,
        nonce: Date.now(),
      })
      onReadyRef.current?.()
    }

    const handleMessage = (event: MessageEvent<ViewerMessageEnvelope>) => {
      if (event.origin !== window.location.origin) return
      const envelope = event.data
      if (!envelope || envelope.__agentboardOfficeViewer !== true) return
      if (envelope.channel !== channel) return
      const msg = envelope.message
      if (!msg || typeof msg.type !== 'string') return

      switch (msg.type) {
        case 'init': {
          void sendOpenPayload()
          break
        }
        case 'images': {
          postToIframe('images', {
            images: [
              {
                src: fetchUrl,
                title: fileName,
                ext,
                mime: mimeType,
              },
            ],
            current: 0,
          })
          onReadyRef.current?.()
          break
        }
        case 'change': {
          if (!readOnly) onDirtyChangeRef.current?.(true)
          break
        }
        case 'save': {
          const bytes = Array.isArray(msg.content)
            ? new Uint8Array(msg.content as number[])
            : new TextEncoder().encode(typeof msg.content === 'string' ? msg.content : '')
          const saveHandler = onSaveBytesRef.current
          if (readOnly || !saveHandler) {
            triggerBrowserDownload(bytes, fileName)
            resolvePendingSave(false)
            break
          }
          // Some upstream editors (e.g. DocxEditor + Word.tsx) emit two back-to-back
          // save events for a single Ctrl+S; skip the duplicate so the second PUT does
          // not race against the first write's updated mtimeMs and trigger a false 409.
          const now = Date.now()
          if (
            saveInFlightRef.current ||
            (lastSavedDigestRef.current &&
              lastSavedDigestRef.current.length === bytes.byteLength &&
              now - lastSavedDigestRef.current.at < 400)
          ) {
            break
          }
          saveInFlightRef.current = true
          void saveHandler(bytes)
            .then((ok) => {
              if (ok) {
                lastSavedDigestRef.current = { length: bytes.byteLength, at: Date.now() }
                onDirtyChangeRef.current?.(false)
                postToIframe('saveDone')
              }
              resolvePendingSave(ok)
            })
            .catch(() => {
              resolvePendingSave(false)
            })
            .finally(() => {
              saveInFlightRef.current = false
            })
          break
        }
        case 'saveAs': {
          const payload = msg.content as { content?: unknown; ext?: unknown } | null
          if (payload && Array.isArray(payload.content)) {
            const bytes = new Uint8Array(payload.content as number[])
            const targetName = saveAsFileName(fileName, typeof payload.ext === 'string' ? payload.ext : undefined)
            triggerBrowserDownload(bytes, targetName)
          }
          break
        }
        case 'openExternal': {
          if (typeof msg.content === 'string' && /^https?:\/\//i.test(msg.content)) {
            window.open(msg.content, '_blank', 'noopener,noreferrer')
          }
          break
        }
        case 'editInVSCode': {
          onSwitchToSourceRef.current?.()
          break
        }
        default:
          break
      }
    }

    window.addEventListener('message', handleMessage)
    return () => {
      controller.abort()
      window.removeEventListener('message', handleMessage)
    }
  }, [channel, fetchUrl, fileName, filePath, mimeType, postToIframe, readOnly, route, t])

  return (
    <iframe
      ref={iframeRef}
      key={channel}
      src={iframeSrc}
      title={fileName}
      data-testid="office-preview-frame"
      data-office-route={route}
      className="h-full min-h-[60dvh] w-full border-0 bg-base"
      onError={() => onErrorRef.current?.(t('files.previewFailed'))}
    />
  )
}
