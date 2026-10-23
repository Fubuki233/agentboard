import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DirectoryCreateResponse, DirectoryListing } from '@shared/types'
import { FolderIcon } from '@untitledui-icons/react/line'
import { FolderPlusIcon } from './LocalIcons'
import {
  resolveSystemUserPathPreferences,
  useSettingsStore,
} from '../stores/settingsStore'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface DirectoryBrowserProps {
  onSelect: (path: string) => void
  onCancel: () => void
  initialPath?: string
}

export function DirectoryBrowser({
  onSelect,
  onCancel,
  initialPath,
}: DirectoryBrowserProps) {
  const { t } = useAppTranslation()
  const [currentPath, setCurrentPath] = useState(initialPath || '~')
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [highlightIndex, setHighlightIndex] = useState(-1)
  // null = not creating; otherwise the folder name being typed.
  const [newFolderName, setNewFolderName] = useState<string | null>(null)
  const [newFolderError, setNewFolderError] = useState<string | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const legacyRecentPaths = useSettingsStore((state) => state.recentPaths)
  const systemUserPaths = useSettingsStore((state) => state.systemUserPaths)
  const selectedSystemUser = useSettingsStore((state) => state.selectedSystemUser)
  const recentPaths = useMemo(
    () => resolveSystemUserPathPreferences(
      systemUserPaths,
      selectedSystemUser,
      { recentPaths: legacyRecentPaths }
    ).recentPaths,
    [legacyRecentPaths, selectedSystemUser, systemUserPaths]
  )

  const fetchListing = useCallback(async (path: string) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller

    setLoading(true)
    setError(null)
    setListing(null)
    setHighlightIndex(-1)
    setCurrentPath(path)

    try {
      const response = await fetch(
        `/api/directories?path=${encodeURIComponent(path)}${
          selectedSystemUser
            ? `&systemUser=${encodeURIComponent(selectedSystemUser)}`
            : ''
        }`,
        { signal }
      )
      if (!response.ok) {
        const payload = (await response.json()) as { message?: string }
        throw new Error(payload.message || t('directory.loadFailed'))
      }
      const data = (await response.json()) as DirectoryListing
      if (abortRef.current !== controller) {
        return
      }
      setListing(data)
      setCurrentPath(data.path)
    } catch (fetchError) {
      if (abortRef.current !== controller) {
        return
      }
      const errorObj = fetchError as { name?: string; message?: string }
      if (errorObj?.name !== 'AbortError') {
        setError(errorObj?.message || t('directory.loadFailed'))
      }
    } finally {
      if (abortRef.current === controller) {
        setLoading(false)
      }
    }
  }, [selectedSystemUser, t])

  useEffect(() => {
    fetchListing(initialPath || '~')
    return () => {
      abortRef.current?.abort()
    }
  }, [fetchListing, initialPath])

  const directories = listing?.directories ?? []
  const displayPath = listing?.path || currentPath
  const parentPath = listing?.parent
  const isNamingFolder = newFolderName !== null

  const cancelNewFolder = useCallback(() => {
    setNewFolderName(null)
    setNewFolderError(null)
  }, [])

  const submitNewFolder = useCallback(async () => {
    const name = newFolderName?.trim() ?? ''
    if (!name || !listing || creatingFolder) return
    setCreatingFolder(true)
    setNewFolderError(null)
    try {
      const response = await fetch('/api/directories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: listing.path,
          name,
          ...(selectedSystemUser ? { systemUser: selectedSystemUser } : {}),
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as
        Partial<DirectoryCreateResponse> & { message?: string }
      if (!response.ok || !payload.path) {
        throw new Error(payload.message || t('directory.createFailed'))
      }
      setNewFolderName(null)
      fetchListing(payload.path)
    } catch (createError) {
      setNewFolderError((createError as Error).message || t('directory.createFailed'))
    } finally {
      setCreatingFolder(false)
    }
  }, [creatingFolder, fetchListing, listing, newFolderName, selectedSystemUser, t])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // While naming a folder, Escape only closes the name form and the other
      // keys belong to the input (Backspace/Enter must not navigate).
      if (isNamingFolder) {
        if (event.key === 'Escape') {
          event.preventDefault()
          cancelNewFolder()
        }
        return
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
        return
      }

      if (loading) return

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightIndex((prev) => {
          if (directories.length === 0) return -1
          if (prev < 0) return 0
          return Math.min(prev + 1, directories.length - 1)
        })
        return
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightIndex((prev) => {
          if (directories.length === 0) return -1
          if (prev < 0) return directories.length - 1
          return Math.max(prev - 1, 0)
        })
        return
      }

      if (event.key === 'Enter') {
        event.preventDefault()
        const entry = directories[highlightIndex]
        if (entry) {
          fetchListing(entry.path)
        } else if (displayPath) {
          onSelect(displayPath)
        }
        return
      }

      if (event.key === 'Backspace') {
        if (parentPath) {
          event.preventDefault()
          fetchListing(parentPath)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    cancelNewFolder,
    directories,
    displayPath,
    fetchListing,
    highlightIndex,
    isNamingFolder,
    loading,
    onCancel,
    onSelect,
    parentPath,
  ])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('directory.title')}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
      data-testid="directory-browser"
    >
      <div className="w-full max-w-lg border border-border bg-elevated p-4">
        <div className="flex items-center gap-3 border-b border-border pb-2">
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (parentPath) {
                fetchListing(parentPath)
              }
            }}
            disabled={!parentPath || loading}
          >
            {t('directory.up')}
          </button>
          <div
            className="min-w-0 flex-1 truncate text-xs font-mono text-secondary"
            title={displayPath}
            data-testid="directory-current-path"
          >
            {displayPath}
          </div>
          <button
            type="button"
            className="btn flex items-center gap-1"
            onClick={() => {
              setNewFolderName('')
              setNewFolderError(null)
            }}
            disabled={loading || !listing || isNamingFolder}
            data-testid="directory-new-folder"
          >
            <FolderPlusIcon width={14} height={14} aria-hidden="true" />
            {t('directory.newFolder')}
          </button>
        </div>

        {isNamingFolder ? (
          <form
            className="mt-3"
            onSubmit={(event) => {
              event.preventDefault()
              void submitNewFolder()
            }}
            data-testid="directory-new-folder-form"
          >
            <div className="flex gap-2">
              <input
                autoFocus
                value={newFolderName}
                onChange={(event) => {
                  setNewFolderName(event.target.value)
                  setNewFolderError(null)
                }}
                placeholder={t('directory.newFolderPlaceholder')}
                aria-label={t('directory.newFolderPlaceholder')}
                className="input min-w-0 flex-1 text-xs"
                disabled={creatingFolder}
                data-testid="directory-new-folder-input"
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={creatingFolder || !newFolderName.trim()}
              >
                {t('common.create')}
              </button>
              <button
                type="button"
                className="btn"
                onClick={cancelNewFolder}
                disabled={creatingFolder}
              >
                {t('common.cancel')}
              </button>
            </div>
            {newFolderError ? (
              <p className="mt-2 text-xs text-danger" data-testid="directory-new-folder-error">
                {newFolderError}
              </p>
            ) : null}
          </form>
        ) : null}

        <div className="mt-3 max-h-60 overflow-y-auto border border-border bg-surface">
          {loading ? (
            <div
              className="px-3 py-4 text-xs text-muted"
              data-testid="directory-loading"
            >
              {t('directory.loading')}
            </div>
          ) : error ? (
            <div className="px-3 py-4 text-xs" data-testid="directory-error">
              <p className="text-danger">{error}</p>
              <button
                type="button"
                className="btn mt-3"
                onClick={() => fetchListing(currentPath)}
              >
                {t('common.retry')}
              </button>
            </div>
          ) : directories.length === 0 ? (
            <div
              className="px-3 py-4 text-xs text-muted"
              data-testid="directory-empty"
            >
              {t('directory.empty')}
            </div>
          ) : (
            <div className="py-1">
              {directories.map((entry, index) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => fetchListing(entry.path)}
                  onMouseEnter={() => setHighlightIndex(index)}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs ${
                    index === highlightIndex ? 'bg-hover text-primary' : 'text-secondary'
                  }`}
                  data-testid="directory-entry"
                  data-entry-name={entry.name}
                  data-entry-path={entry.path}
                >
                  <FolderIcon
                    width={14}
                    height={14}
                    className="shrink-0 text-muted"
                    aria-hidden="true"
                  />
                  <span className="truncate">{entry.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {listing?.truncated ? (
          <p className="mt-2 text-[10px] text-muted">
            {t('directory.truncated')}
          </p>
        ) : null}

        <div className="mt-4 border-t border-border pt-3">
          <div className="text-[10px] uppercase tracking-wider text-secondary">
            {t('directory.recent')}
          </div>
          {recentPaths.length === 0 ? (
            <p className="mt-2 text-xs text-muted">{t('directory.noRecent')}</p>
          ) : (
            <div className="mt-2 space-y-1">
              {recentPaths.map((pathEntry) => (
                <button
                  key={pathEntry}
                  type="button"
                  className="block w-full truncate text-left text-xs text-secondary hover:text-primary"
                  onClick={() => fetchListing(pathEntry)}
                  title={pathEntry}
                  data-testid="directory-recent"
                  data-recent-path={pathEntry}
                >
                  {pathEntry}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="btn">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (displayPath) {
                onSelect(displayPath)
              }
            }}
            className="btn btn-primary"
            disabled={loading || !displayPath}
          >
            {t('common.select')}
          </button>
        </div>
      </div>
    </div>
  )
}
