/**
 * useFileViewer.tsx - Opens file previews and the file manager for a session.
 * A file link shows only its preview; the manager opens on request, at the
 * file's own folder even when that lies outside the session's project.
 * The dialogs render into document.body, so a split pane (whose layout makes
 * it the containing block of fixed children) cannot clip them to its bounds.
 */
import { Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Session } from '@shared/types'
import type { FilePreviewTarget } from '../components/FilePreviewModal'

const FileManagerModal = lazy(() => import('../components/FileManagerModal'))
const FilePreviewModal = lazy(() => import('../components/FilePreviewModal'))

export function useFileViewer(session: Session | null, systemUser: string, fallback: ReactNode = null) {
  const [preview, setPreview] = useState<FilePreviewTarget | null>(null)
  const [manager, setManager] = useState<{ reveal: string | null; directory: string | null } | null>(null)

  const openPreview = useCallback((path: string, line?: number, column?: number) => {
    setPreview({ path, line, column })
  }, [])
  const openManager = useCallback(() => setManager({ reveal: null, directory: null }), [])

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

  return { openPreview, openManager, viewer: viewer && portalToBody(viewer) }
}

function portalToBody(node: ReactNode): ReactNode {
  return typeof document === 'undefined' ? node : createPortal(node, document.body)
}
