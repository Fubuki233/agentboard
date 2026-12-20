/**
 * useFileViewer.tsx - Opens file previews and the file manager for a session.
 * On the desktop workspace a file opens as a tab beside the terminals; elsewhere
 * (phone layout, board view) it opens as a floating preview. The manager opens on request, at the
 * file's own folder even when that lies outside the session's project.
 * The dialogs render into document.body, so a split pane (whose layout makes
 * it the containing block of fixed children) cannot clip them to its bounds.
 */
import { Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Session } from '@shared/types'
import type { FilePreviewTarget } from '../components/FilePreviewModal'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { resolveEntry } from '../lib/fileManagerApi'

const FileManagerModal = lazy(() => import('../components/FileManagerModal'))
const FilePreviewModal = lazy(() => import('../components/FilePreviewModal'))

export function useFileViewer(session: Session | null, systemUser: string, fallback: ReactNode = null) {
  const [preview, setPreview] = useState<FilePreviewTarget | null>(null)
  const [manager, setManager] = useState<{ reveal: string | null; directory: string | null } | null>(null)

  const sessionId = session?.id ?? null
  const openPreview = useCallback((path: string, line?: number, column?: number) => {
    const workspace = useWorkspaceStore.getState()
    if (!sessionId || !workspace.fileTabsAvailable) {
      setPreview({ path, line, column })
      return
    }
    // A folder has no preview: open it in the file manager here, rather than in a
    // tab that would close itself and take the manager with it. Anything that
    // does not resolve still opens a tab, which shows why.
    void resolveEntry({ sessionId, systemUser }, path).then(
      (entry) => {
        if (entry.type === 'directory') setManager({ reveal: null, directory: entry.path })
        else workspace.openFile({ sessionId, systemUser, path: entry.path, line, column })
      },
      () => workspace.openFile({ sessionId, systemUser, path, line, column })
    )
  }, [sessionId, systemUser])
  const openManager = useCallback(() => setManager({ reveal: null, directory: null }), [])
  const openDirectory = useCallback((directory: string) => setManager({ reveal: null, directory }), [])
  const revealInManager = useCallback((path: string) => setManager({ reveal: path, directory: null }), [])

  useEffect(() => {
    if (!preview || manager) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setPreview(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [preview, manager])

  const viewer = session && (preview || manager) ? (
    <Suspense fallback={fallback}>
      {preview && (
        <FilePreviewModal
          sessionId={session.id}
          systemUser={systemUser}
          path={preview.path}
          name={preview.name}
          line={preview.line}
          column={preview.column}
          onClose={() => setPreview(null)}
          onOpenDirectory={(directory) => {
            setPreview(null)
            setManager({ reveal: null, directory })
          }}
          onShowInFileManager={(path) => {
            setPreview(null)
            setManager({ reveal: path, directory: null })
          }}
        />
      )}
      {manager && (
        <FileManagerModal
          session={session}
          systemUser={systemUser}
          initialDirectory={manager.directory}
          revealPath={manager.reveal}
          onClose={() => setManager(null)}
        />
      )}
    </Suspense>
  ) : null

  return { openPreview, openManager, openDirectory, revealInManager, viewer: viewer && portalToBody(viewer) }
}

function portalToBody(node: ReactNode): ReactNode {
  return typeof document === 'undefined' || !document.body ? node : createPortal(node, document.body)
}
