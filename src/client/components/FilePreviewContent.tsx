// FilePreviewContent.tsx - A file's preview and editor: editable Monaco in workspace
// tabs (with VS Code-style 409 save-conflict Compare/Overwrite/Revert), read-only
// previews for floating dialogs, Markdown, images, and PDF.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  describeFilePreview,
  isHtmlFileName,
  isMarkdownFileName,
  isSpreadsheetTextFileName,
  isSvgFileName,
  type OfficeViewerRoute,
} from '@shared/filePreview'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  dispatchChatPromptInsert,
  formatEditorChatSnippet,
  toRelativeWorkspacePath,
  type EditorChatAction,
} from '../lib/chatPromptInsert'
import { FileIcon } from './LocalIcons'
import ImageLightbox, { ZoomableImageCanvas } from './ImageLightbox'
import MarkdownDocumentContent from './MarkdownDocumentContent'
import MediaFilePreview from './MediaFilePreview'
import OfficeFilePreview from './OfficeFilePreview'
import { FileDialogHeader, FileTabActions, type FileViewSwitch } from './FilePreviewActions'
import { ExplorerContextMenu, type MenuEntry } from './explorer/ExplorerContextMenu'
import type { EditorSelectionPayload } from './MonacoFilePreview'
import { appPath } from '../lib/basePath'
import { startDownload } from '../stores/downloadStore'
import { useSessionStore } from '../stores/sessionStore'

const MonacoFilePreview = lazy(() => import('./MonacoFilePreview'))

export interface FilePreviewTarget {
  path: string
  name?: string
  line?: number
  column?: number
}

export interface FileSaveConflict {
  diskMtimeMs: number
  diskContent: string
  comparing: boolean
}

export interface BinarySaveConflict {
  diskMtimeMs: number
  pendingBytes: Uint8Array
}

export interface FilePreviewContentProps {
  sessionId: string
  systemUser: string
  path: string
  name?: string
  line?: number
  column?: number
  /** Shows a close button in the header; a tab closes from its own tab instead. */
  onClose?: () => void
  /** Pointer handlers that let a floating dialog be dragged by this header. */
  headerProps?: HTMLAttributes<HTMLDivElement>
  dragging?: boolean
  /** A tab has no header: its name is on the tab, and its buttons go into actionsSlot. */
  variant?: 'dialog' | 'tab'
  /** The place in the tab bar for a tab's buttons, null while the tab is not on show. */
  actionsSlot?: HTMLElement | null
  /** Called with a path the user typed into the header path field. */
  onOpenPath?: (value: string) => Promise<string | null> | void
  /** Called when the requested path resolves to a folder instead of a file. */
  onOpenDirectory?: (path: string) => void
  /** Offers a button that reveals the resolved file in the file manager. */
  onShowInFileManager?: (path: string) => void
  /** Notifies the tab host when unsaved edit state changes. */
  onDirtyChange?: (dirty: boolean) => void
  /** Registers an async save callback so closing a dirty tab can Save & Close. */
  onRegisterSave?: (save: (() => Promise<boolean>) | null) => void
}

export interface ResolvedFileReference {
  path: string
  name: string
  type: 'file' | 'directory'
}

export function fileUrl(
  action: 'resolve' | 'preview' | 'download' | 'binary',
  sessionId: string,
  systemUser: string,
  path: string
): string {
  const params = new URLSearchParams({ sessionId, systemUser, path })
  return appPath(`/api/files/${action}?${params.toString()}`)
}

export function htmlRenderUrl(
  sessionId: string,
  systemUser: string,
  filePath: string
): string {
  const encodedSegments = filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return appPath(
    `/api/files/render/session=${encodeURIComponent(sessionId)}/user=${encodeURIComponent(systemUser)}/${encodedSegments}`
  )
}

function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export function resolveMarkdownAssetPath(documentPath: string, source: string): string | null {
  let trimmed = source.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null
  if (/^file:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^file:\/\//i, '')
    // Windows file:///C:/... -> C:/...
    if (/^\/[a-zA-Z]:\//.test(trimmed)) trimmed = trimmed.slice(1)
  } else if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    return null
  }

  const withoutSuffix = trimmed.split(/[?#]/, 1)[0] ?? ''
  let decoded = withoutSuffix
  try {
    decoded = decodeURIComponent(withoutSuffix)
  } catch {
    // Keep the literal path when it contains an invalid percent escape.
  }
  decoded = decoded.replace(/\\/g, '/')

  const normalizedDocumentPath = documentPath.replace(/\\/g, '/')
  const absolute = decoded.startsWith('/')
  const segments = absolute
    ? []
    : normalizedDocumentPath.split('/').slice(0, -1).filter(Boolean)
  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  if (segments.length === 0) return null
  const leadingSlash = absolute || normalizedDocumentPath.startsWith('/') ? '/' : ''
  return `${leadingSlash}${segments.join('/')}`
}

export default function FilePreviewContent({
  sessionId,
  systemUser,
  path,
  name = pathName(path),
  line,
  column,
  onClose,
  headerProps,
  dragging = false,
  variant = 'dialog',
  actionsSlot = null,
  onOpenPath,
  onOpenDirectory,
  onShowInFileManager,
  onDirtyChange,
  onRegisterSave,
}: FilePreviewContentProps) {
  const { t } = useAppTranslation()
  const sessionRoot = useSessionStore(
    (state) => state.sessions.find((item) => item.id === sessionId)?.projectPath
  )
  const onOpenDirectoryRef = useRef(onOpenDirectory)
  onOpenDirectoryRef.current = onOpenDirectory
  const [resolvedPath, setResolvedPath] = useState<string | null>(path.startsWith('/') ? path : null)
  const [resolvedName, setResolvedName] = useState(name)
  const descriptor = useMemo(() => describeFilePreview(resolvedName), [resolvedName])
  const markdown = useMemo(() => isMarkdownFileName(resolvedName), [resolvedName])
  const html = useMemo(() => isHtmlFileName(resolvedName), [resolvedName])
  const svg = useMemo(() => isSvgFileName(resolvedName), [resolvedName])
  const spreadsheetText = useMemo(() => isSpreadsheetTextFileName(resolvedName), [resolvedName])
  const resolveUrl = useMemo(
    () => fileUrl('resolve', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const previewUrl = useMemo(
    () => resolvedPath ? fileUrl('preview', sessionId, systemUser, resolvedPath) : '',
    [resolvedPath, sessionId, systemUser]
  )
  const renderUrl = useMemo(
    () => resolvedPath ? htmlRenderUrl(sessionId, systemUser, resolvedPath) : '',
    [resolvedPath, sessionId, systemUser]
  )
  const downloadUrl = useMemo(
    () => fileUrl('download', sessionId, systemUser, resolvedPath ?? path),
    [path, resolvedPath, sessionId, systemUser]
  )
  const resolveMarkdownImageUrl = useMemo(
    () => (source: string) => {
      const assetPath = resolveMarkdownAssetPath(resolvedPath ?? path, source)
      return assetPath ? fileUrl('preview', sessionId, systemUser, assetPath) : null
    },
    [path, resolvedPath, sessionId, systemUser]
  )
  const [textContent, setTextContent] = useState('')
  const [draftContent, setDraftContent] = useState('')
  const [fileMtimeMs, setFileMtimeMs] = useState<number | undefined>(undefined)
  const [loading, setLoading] = useState(descriptor.kind !== 'unsupported')
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<FileSaveConflict | null>(null)
  const [binaryConflict, setBinaryConflict] = useState<BinarySaveConflict | null>(null)
  const [officeDirty, setOfficeDirty] = useState(false)
  const [officeReloadKey, setOfficeReloadKey] = useState(0)
  const [mediaError, setMediaError] = useState(false)
  const [markdownView, setMarkdownView] = useState<'reader' | 'source'>('reader')
  const [htmlView, setHtmlView] = useState<'preview' | 'source'>(line ? 'source' : 'preview')
  const [richTextView, setRichTextView] = useState<'preview' | 'source'>(line ? 'source' : 'preview')
  const [htmlReloadKey, setHtmlReloadKey] = useState(0)
  const [enlargedImage, setEnlargedImage] = useState<{ src: string; alt: string } | null>(null)
  const [readerMenu, setReaderMenu] = useState<{ x: number; y: number; selectionText: string } | null>(null)
  const htmlPreviewVisible = descriptor.kind === 'text' && html && htmlView === 'preview'
  const svgOfficeVisible = descriptor.kind === 'text' && svg && richTextView === 'preview'
  const spreadsheetOfficeVisible = descriptor.kind === 'text' && spreadsheetText && richTextView === 'preview'
  const officeRoute: OfficeViewerRoute | null =
    descriptor.kind === 'office'
      ? (descriptor.officeRoute ?? null)
      : svgOfficeVisible
        ? 'svg'
        : spreadsheetOfficeVisible
          ? 'excel'
          : null
  const officeVisible = officeRoute !== null
  const mediaVisible = descriptor.kind === 'video' || descriptor.kind === 'audio'
  const sourceEditorVisible =
    descriptor.kind === 'text' &&
    (!markdown || markdownView === 'source') &&
    (!html || htmlView === 'source') &&
    (!svg || richTextView === 'source') &&
    (!spreadsheetText || richTextView === 'source')

  const canEditText = variant === 'tab' && descriptor.kind === 'text' && !truncated && !officeVisible
  const canEditOffice =
    variant === 'tab' &&
    ((descriptor.kind === 'office' && descriptor.officeEditable === true) ||
      svgOfficeVisible ||
      spreadsheetOfficeVisible)
  const textDirty = canEditText && draftContent !== textContent
  const dirty = textDirty || (officeVisible && canEditOffice && officeDirty)

  const draftContentRef = useRef(draftContent)
  draftContentRef.current = draftContent
  const fileMtimeRef = useRef(fileMtimeMs)
  fileMtimeRef.current = fileMtimeMs
  const officeTriggerSaveRef = useRef<(() => Promise<boolean>) | null>(null)

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    setMarkdownView('reader')
    setHtmlView(line ? 'source' : 'preview')
    setRichTextView(line ? 'source' : 'preview')
    setHtmlReloadKey(0)
    setOfficeReloadKey(0)
    setOfficeDirty(false)
    setMediaError(false)
    setEnlargedImage(null)
    setReaderMenu(null)
    setConflict(null)
    setBinaryConflict(null)
    setSaveError(null)
  }, [path, line])

  useEffect(() => {
    if (!enlargedImage) return
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setEnlargedImage(null)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [enlargedImage])

  useEffect(() => {
    const controller = new AbortController()
    setResolvedPath(null)
    setResolvedName(name)
    setLoading(true)
    setError(null)
    setTextContent('')
    setDraftContent('')
    setFileMtimeMs(undefined)
    setTruncated(false)
    setConflict(null)
    setSaveError(null)
    void fetch(resolveUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          let message: string = t('files.resolveFailed')
          try {
            const payload = await response.json() as { message?: string }
            if (payload.message) message = payload.message
          } catch {
            // Keep the localized fallback for non-JSON proxy errors.
          }
          throw new Error(message)
        }
        const rawResolveMtime = response.headers.get('x-agentboard-file-mtime-ms')
        const parsedResolveMtime =
          rawResolveMtime !== null && rawResolveMtime !== '' ? Number(rawResolveMtime) : undefined
        const payload = await response.json() as {
          path?: unknown
          name?: unknown
          type?: unknown
        }
        if (typeof payload.path !== 'string' || !payload.path) {
          throw new Error(t('files.resolveFailed'))
        }
        if (payload.type === 'directory') {
          if (!onOpenDirectoryRef.current) throw new Error(t('files.notAFile'))
          onOpenDirectoryRef.current(payload.path)
          return
        }
        setResolvedPath(payload.path)
        if (typeof payload.name === 'string' && payload.name) setResolvedName(payload.name)
        if (parsedResolveMtime !== undefined && Number.isFinite(parsedResolveMtime)) {
          setFileMtimeMs(parsedResolveMtime)
        }
      })
      .catch((resolveError: unknown) => {
        if (controller.signal.aborted) return
        setError(resolveError instanceof Error ? resolveError.message : t('files.resolveFailed'))
        setLoading(false)
      })
    return () => controller.abort()
  }, [name, resolveUrl, t])

  useEffect(() => {
    if (!resolvedPath) return
    if (descriptor.kind !== 'text' || htmlPreviewVisible || officeVisible) {
      setLoading(descriptor.kind !== 'unsupported')
      setError(null)
      setMediaError(false)
      setTextContent('')
      setDraftContent('')
      setTruncated(false)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setTextContent('')
    setDraftContent('')
    setFileMtimeMs(undefined)
    setTruncated(false)
    setConflict(null)
    setSaveError(null)
    void fetch(previewUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          let message: string = t('files.previewFailed')
          try {
            const payload = await response.json() as { message?: string }
            if (payload.message) message = payload.message
          } catch {
            // Keep the localized fallback for non-JSON proxy errors.
          }
          throw new Error(message)
        }
        const isTruncated = response.headers.get('x-agentboard-preview-truncated') === 'true'
        const rawMtime = response.headers.get('x-agentboard-file-mtime-ms')
        const parsedMtime = rawMtime !== null && rawMtime !== '' ? Number(rawMtime) : undefined
        const loadedText = await response.text()
        setTruncated(isTruncated)
        setFileMtimeMs(parsedMtime !== undefined && Number.isFinite(parsedMtime) ? parsedMtime : undefined)
        setTextContent(loadedText)
        setDraftContent(loadedText)
      })
      .catch((previewError: unknown) => {
        if (controller.signal.aborted) return
        setError(previewError instanceof Error ? previewError.message : t('files.previewFailed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [descriptor.kind, htmlPreviewVisible, officeVisible, previewUrl, resolvedPath, t])

  const saveFile = useCallback(
    async (options?: { force?: boolean }): Promise<boolean> => {
      if (!canEditText || !resolvedPath) return false
      setSaving(true)
      setSaveError(null)
      const contentToSave = draftContentRef.current
      try {
        const response = await fetch(appPath('/api/files/content'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            systemUser,
            path: resolvedPath,
            content: contentToSave,
            expectedMtimeMs: options?.force ? undefined : fileMtimeRef.current,
            force: options?.force === true,
          }),
        })
        if (response.status === 409) {
          const payload = (await response.json().catch(() => null)) as {
            diskMtimeMs?: unknown
            diskContent?: unknown
            message?: unknown
          } | null
          if (typeof payload?.diskContent === 'string' && typeof payload?.diskMtimeMs === 'number') {
            setConflict({
              diskMtimeMs: payload.diskMtimeMs,
              diskContent: payload.diskContent,
              comparing: false,
            })
            return false
          }
          setSaveError(typeof payload?.message === 'string' ? payload.message : '文件已在磁盘被修改，保存冲突')
          return false
        }
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { message?: string } | null
          setSaveError(payload?.message || '保存失败')
          return false
        }
        const payload = (await response.json()) as { mtimeMs?: number }
        setTextContent(contentToSave)
        if (typeof payload.mtimeMs === 'number' && Number.isFinite(payload.mtimeMs)) {
          setFileMtimeMs(payload.mtimeMs)
        }
        setConflict(null)
        setSaveError(null)
        return true
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : '保存失败')
        return false
      } finally {
        setSaving(false)
      }
    },
    [canEditText, resolvedPath, sessionId, systemUser]
  )

  const saveBinaryFile = useCallback(
    async (bytes: Uint8Array, options?: { force?: boolean }): Promise<boolean> => {
      if (!canEditOffice || !resolvedPath) return false
      setSaving(true)
      setSaveError(null)
      try {
        const params = new URLSearchParams({
          sessionId,
          systemUser,
          path: resolvedPath,
        })
        if (!options?.force && fileMtimeRef.current !== undefined) {
          params.set('expectedMtimeMs', String(fileMtimeRef.current))
        }
        if (options?.force) {
          params.set('force', '1')
        }
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        const response = await fetch(appPath(`/api/files/binary?${params.toString()}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: copy,
        })
        if (response.status === 409) {
          const payload = (await response.json().catch(() => null)) as {
            diskMtimeMs?: unknown
            message?: unknown
          } | null
          if (typeof payload?.diskMtimeMs === 'number') {
            setBinaryConflict({
              diskMtimeMs: payload.diskMtimeMs,
              pendingBytes: copy,
            })
            return false
          }
          setSaveError(typeof payload?.message === 'string' ? payload.message : '文件已在磁盘被修改，保存冲突')
          return false
        }
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { message?: string } | null
          setSaveError(payload?.message || '保存失败')
          return false
        }
        const payload = (await response.json()) as { mtimeMs?: number }
        if (typeof payload.mtimeMs === 'number' && Number.isFinite(payload.mtimeMs)) {
          setFileMtimeMs(payload.mtimeMs)
        }
        setOfficeDirty(false)
        setBinaryConflict(null)
        setSaveError(null)
        return true
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : '保存失败')
        return false
      } finally {
        setSaving(false)
      }
    },
    [canEditOffice, resolvedPath, sessionId, systemUser]
  )

  const handleRegisterOfficeSave = useCallback((trigger: (() => Promise<boolean>) | null) => {
    officeTriggerSaveRef.current = trigger
  }, [])

  useEffect(() => {
    if (!onRegisterSave) return
    if (canEditText) {
      onRegisterSave(() => saveFile())
    } else if (officeVisible && canEditOffice) {
      onRegisterSave(() => (officeTriggerSaveRef.current ? officeTriggerSaveRef.current() : Promise.resolve(false)))
    } else {
      onRegisterSave(null)
    }
    return () => onRegisterSave(null)
  }, [canEditOffice, canEditText, officeVisible, onRegisterSave, saveFile])

  const handleReloadOfficeFromDisk = useCallback(() => {
    if (binaryConflict) {
      setFileMtimeMs(binaryConflict.diskMtimeMs)
    }
    setBinaryConflict(null)
    setSaveError(null)
    setOfficeDirty(false)
    setLoading(true)
    setOfficeReloadKey((key) => key + 1)
  }, [binaryConflict])

  const handleRevertToDisk = useCallback(() => {
    if (!conflict) return
    setTextContent(conflict.diskContent)
    setDraftContent(conflict.diskContent)
    setFileMtimeMs(conflict.diskMtimeMs)
    setConflict(null)
    setSaveError(null)
  }, [conflict])

  const handleEditorChatAction = useCallback(
    (action: EditorChatAction, selection: EditorSelectionPayload) => {
      const targetPath = resolvedPath ?? path
      const relativePath = toRelativeWorkspacePath(targetPath, sessionRoot)
      const snippet = formatEditorChatSnippet({
        path: targetPath,
        relativePath,
        selectionText: selection.selectionText,
        startLine: selection.startLine,
        endLine: selection.endLine,
        action,
      })
      if (action === 'copy_location') {
        void navigator.clipboard?.writeText(snippet).catch(() => {})
        return
      }
      dispatchChatPromptInsert({ text: snippet })
    },
    [path, resolvedPath, sessionRoot]
  )

  const finishMediaLoad = () => {
    setLoading(false)
    setError(null)
  }

  const failMediaLoad = () => {
    setLoading(false)
    setError(t('files.previewFailed'))
  }

  const handleDownloadClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    void startDownload({ sessionId, systemUser }, resolvedPath ?? path, resolvedName).catch(() => {})
  }

  const reloadPage = () => {
    setLoading(true)
    setError(null)
    setHtmlReloadKey((key) => key + 1)
  }
  const reloadOffice = () => {
    setLoading(true)
    setError(null)
    setOfficeDirty(false)
    setBinaryConflict(null)
    setOfficeReloadKey((key) => key + 1)
  }
  let view: FileViewSwitch | null = null
  if (markdown) {
    view = {
      kind: 'markdown',
      isSource: markdownView === 'source',
      onChange: (isSource) => setMarkdownView(isSource ? 'source' : 'reader'),
    }
  } else if (html) {
    view = {
      kind: 'html',
      isSource: htmlView === 'source',
      onChange: (isSource) => setHtmlView(isSource ? 'source' : 'preview'),
      pageUrl: renderUrl || undefined,
      onReload: htmlView === 'preview' && resolvedPath ? reloadPage : undefined,
    }
  } else if (spreadsheetText) {
    view = {
      kind: 'table',
      isSource: richTextView === 'source',
      onChange: (isSource) => {
        setOfficeDirty(false)
        setBinaryConflict(null)
        setRichTextView(isSource ? 'source' : 'preview')
      },
      onReload: richTextView === 'preview' && resolvedPath ? reloadOffice : undefined,
    }
  } else if (svg) {
    view = {
      kind: 'svg',
      isSource: richTextView === 'source',
      onChange: (isSource) => {
        setOfficeDirty(false)
        setBinaryConflict(null)
        setRichTextView(isSource ? 'source' : 'preview')
      },
      onReload: richTextView === 'preview' && resolvedPath ? reloadOffice : undefined,
    }
  }
  const actions = {
    name: resolvedName,
    downloadUrl,
    onDownload: handleDownloadClick,
    onShowInFileManager: onShowInFileManager && (() => onShowInFileManager(resolvedPath ?? path)),
    save: canEditText
      ? {
          dirty: textDirty,
          saving,
          onSave: () => void saveFile(),
        }
      : officeVisible && canEditOffice
        ? {
            dirty: officeDirty,
            saving,
            onSave: () => void officeTriggerSaveRef.current?.(),
          }
        : undefined,
    view,
  }

  return (
    <>
        {variant === 'dialog' ? (
          <FileDialogHeader
            {...actions}
            location={`${resolvedPath ?? path}${line ? `:${line}${column ? `:${column}` : ''}` : ''}`}
            path={resolvedPath ?? path}
            onOpenPath={onOpenPath}
            onClose={onClose}
            dragProps={headerProps}
            dragging={dragging}
          />
        ) : (
          actionsSlot && createPortal(<FileTabActions {...actions} />, actionsSlot)
        )}

        {conflict && (
          <div
            role="alert"
            data-testid="file-conflict-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-approval/40 bg-approval/10 px-3 py-2 text-xs text-primary"
          >
            <span className="font-medium">
              文件已在磁盘被修改（可能是 Agent 或外部进程写入），保存已中止以避免覆盖。
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="file-conflict-compare"
                onClick={() =>
                  setConflict((curr) => (curr ? { ...curr, comparing: !curr.comparing } : null))
                }
                className="rounded-md border border-border bg-elevated px-2.5 py-1 text-xs font-medium text-primary hover:bg-hover"
              >
                {conflict.comparing ? '退出对比' : '对比差异'}
              </button>
              <button
                type="button"
                data-testid="file-conflict-overwrite"
                disabled={saving}
                onClick={() => void saveFile({ force: true })}
                className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-50"
              >
                覆盖保存
              </button>
              <button
                type="button"
                data-testid="file-conflict-revert"
                onClick={handleRevertToDisk}
                className="rounded-md border border-border bg-surface px-2.5 py-1 text-xs text-secondary hover:bg-hover hover:text-primary"
              >
                采用磁盘版本
              </button>
            </div>
          </div>
        )}

        {binaryConflict && (
          <div
            role="alert"
            data-testid="binary-conflict-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-approval/40 bg-approval/10 px-3 py-2 text-xs text-primary"
          >
            <span className="font-medium">
              文件已在磁盘被修改，保存已中止以避免覆盖。
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="binary-conflict-overwrite"
                disabled={saving}
                onClick={() => void saveBinaryFile(binaryConflict.pendingBytes, { force: true })}
                className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-50"
              >
                覆盖保存
              </button>
              <button
                type="button"
                data-testid="binary-conflict-reload"
                onClick={handleReloadOfficeFromDisk}
                className="rounded-md border border-border bg-surface px-2.5 py-1 text-xs text-secondary hover:bg-hover hover:text-primary"
              >
                重新加载磁盘版本
              </button>
            </div>
          </div>
        )}

        {saveError && !conflict && !binaryConflict && (
          <div
            role="alert"
            data-testid="file-save-error"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-xs text-danger"
          >
            <span>{saveError}</span>
            <button
              type="button"
              onClick={() => setSaveError(null)}
              className="rounded px-1.5 py-0.5 text-xs hover:bg-danger/15"
            >
              关闭
            </button>
          </div>
        )}

        <div className={`relative min-h-0 min-w-0 flex-1 bg-base/70 ${sourceEditorVisible || htmlPreviewVisible || officeVisible || descriptor.kind === 'video' || descriptor.kind === 'pdf' ? 'overflow-hidden' : 'mobile-scroll-y overflow-auto'}`}>
          {htmlPreviewVisible && resolvedPath && !error && (
            <iframe
              key={`${renderUrl}#${htmlReloadKey}`}
              src={renderUrl}
              title={resolvedName}
              data-testid="html-preview-frame"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-presentation"
              allow="autoplay; fullscreen; picture-in-picture; clipboard-read; clipboard-write"
              allowFullScreen
              className="h-full min-h-[60dvh] w-full border-0 bg-white"
              onLoad={finishMediaLoad}
              onError={failMediaLoad}
            />
          )}
          {officeVisible && officeRoute && resolvedPath && !error && (
            <OfficeFilePreview
              route={officeRoute}
              fileName={resolvedName}
              filePath={resolvedPath}
              fetchUrl={spreadsheetOfficeVisible ? renderUrl : previewUrl}
              mimeType={descriptor.contentType}
              readOnly={!canEditOffice}
              reloadKey={officeReloadKey}
              onReady={finishMediaLoad}
              onError={(msg) => {
                setLoading(false)
                setError(msg)
              }}
              onDirtyChange={setOfficeDirty}
              onSaveBytes={canEditOffice ? saveBinaryFile : undefined}
              onSwitchToSource={
                spreadsheetText || svg
                  ? () => {
                      setOfficeDirty(false)
                      setBinaryConflict(null)
                      setRichTextView('source')
                    }
                  : undefined
              }
              onRegisterTriggerSave={canEditOffice ? handleRegisterOfficeSave : undefined}
            />
          )}
          {mediaVisible && resolvedPath && !error && (
            <MediaFilePreview
              kind={descriptor.kind === 'video' ? 'video' : 'audio'}
              src={renderUrl}
              name={resolvedName}
              downloadUrl={downloadUrl}
              onDownload={handleDownloadClick}
              onLoad={finishMediaLoad}
              onError={() => {
                setLoading(false)
                setMediaError(true)
              }}
              mediaError={mediaError}
            />
          )}
          {sourceEditorVisible && !loading && !error && resolvedPath && (
            <Suspense
              fallback={(
                <div className="flex h-full items-center justify-center text-sm text-muted" role="status">
                  {t('files.editorLoading')}
                </div>
              )}
            >
              <MonacoFilePreview
                value={canEditText ? draftContent : textContent}
                filePath={resolvedPath}
                line={line}
                column={column}
                ariaLabel={t('files.codePreview', { name: resolvedName })}
                readOnly={!canEditText}
                onChange={canEditText ? setDraftContent : undefined}
                onSave={canEditText ? () => void saveFile() : undefined}
                diffOriginalValue={conflict?.comparing ? conflict.diskContent : null}
                onEditorChatAction={handleEditorChatAction}
              />
            </Suspense>
          )}
          {descriptor.kind === 'text' && markdown && markdownView === 'reader' && !loading && !error && (
            <article
              className="min-h-full p-4 md:p-8"
              data-testid="markdown-reader"
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                const selected = window.getSelection?.()?.toString().trim() ?? ''
                setReaderMenu({ x: event.clientX, y: event.clientY, selectionText: selected })
              }}
            >
              <MarkdownDocumentContent
                content={canEditText ? draftContent : textContent}
                className="min-w-0"
                resolveImageUrl={resolveMarkdownImageUrl}
                onImageOpen={(src, alt) => setEnlargedImage({ src, alt })}
              />
            </article>
          )}
          {readerMenu && (() => {
            const targetPath = resolvedPath ?? path
            const relativePath = toRelativeWorkspacePath(targetPath, sessionRoot)
            const hasSelection = readerMenu.selectionText.length > 0
            const entries: MenuEntry[] = [
              ...(hasSelection
                ? [
                    {
                      label: '复制选中内容',
                      shortcut: 'Ctrl+C',
                      onSelect: () => {
                        void navigator.clipboard?.writeText(readerMenu.selectionText).catch(() => {})
                      },
                    },
                    'separator' as const,
                  ]
                : []),
              {
                label: hasSelection ? '将选中内容添加到当前聊天' : '添加到当前聊天',
                onSelect: () =>
                  dispatchChatPromptInsert({
                    text: formatEditorChatSnippet({
                      path: targetPath,
                      relativePath,
                      selectionText: readerMenu.selectionText || undefined,
                      action: 'add',
                    }),
                  }),
              },
              ...(hasSelection
                ? [
                    {
                      label: '解释选中内容',
                      onSelect: () =>
                        dispatchChatPromptInsert({
                          text: formatEditorChatSnippet({
                            path: targetPath,
                            relativePath,
                            selectionText: readerMenu.selectionText,
                            action: 'explain',
                          }),
                        }),
                    },
                    {
                      label: '审查选中内容',
                      onSelect: () =>
                        dispatchChatPromptInsert({
                          text: formatEditorChatSnippet({
                            path: targetPath,
                            relativePath,
                            selectionText: readerMenu.selectionText,
                            action: 'review',
                          }),
                        }),
                    },
                  ]
                : []),
              'separator',
              {
                label: '复制路径',
                onSelect: () => void navigator.clipboard?.writeText(targetPath).catch(() => {}),
              },
              {
                label: '复制相对路径',
                onSelect: () => void navigator.clipboard?.writeText(relativePath).catch(() => {}),
              },
              'separator',
              {
                label: '切换到源码编辑',
                onSelect: () => setMarkdownView('source'),
              },
            ]
            return (
              <ExplorerContextMenu
                x={readerMenu.x}
                y={readerMenu.y}
                entries={entries}
                onClose={() => setReaderMenu(null)}
              />
            )
          })()}
          {descriptor.kind === 'image' && resolvedPath && !error && (
            <div className="h-full min-h-[60dvh] w-full p-2 md:p-4">
              <ZoomableImageCanvas
                src={previewUrl}
                alt={resolvedName}
                imageClassName="shadow-xl"
                onLoad={finishMediaLoad}
                onError={failMediaLoad}
                onOpenFullscreen={() => setEnlargedImage({ src: previewUrl, alt: resolvedName })}
              />
            </div>
          )}
          {descriptor.kind === 'pdf' && resolvedPath && !error && (
            <OfficeFilePreview
              route="pdf"
              fileName={resolvedName}
              filePath={resolvedPath}
              fetchUrl={renderUrl}
              mimeType={descriptor.contentType}
              readOnly
              onReady={finishMediaLoad}
              onError={(msg) => {
                setLoading(false)
                setError(msg)
              }}
            />
          )}
          {descriptor.kind === 'unsupported' && resolvedPath && !loading && !error && (
            <div className="flex h-full min-h-60 flex-col items-center justify-center gap-3 p-6 text-center">
              <FileIcon width={32} height={32} className="text-muted" aria-hidden="true" />
              <p className="text-sm text-secondary">{t('files.previewUnsupported')}</p>
              <a className="btn btn-primary" href={downloadUrl} download={resolvedName} onClick={handleDownloadClick}>{t('files.download')}</a>
            </div>
          )}
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-base/80 text-sm text-muted" role="status">
              {t('files.previewLoading')}
            </div>
          )}
          {error && (
            <div className="flex h-full min-h-60 items-center justify-center p-6 text-center text-sm text-danger" role="alert">
              {error}
            </div>
          )}
        </div>
        {truncated && (
          <p className="shrink-0 border-t border-border px-4 py-2 text-xs text-muted">
            {t('files.previewTruncated')}
          </p>
        )}

      {enlargedImage && (
        <ImageLightbox
          src={enlargedImage.src}
          alt={enlargedImage.alt}
          title={enlargedImage.alt}
          ariaLabel={t('files.imagePreview')}
          closeLabel={t('common.close')}
          dataTestId="image-lightbox"
          onClose={() => setEnlargedImage(null)}
        />
      )}
    </>
  )
}
